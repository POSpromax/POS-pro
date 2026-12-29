import type { SupabaseClient } from '@supabase/supabase-js';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';
import { INCREMENTAL_ORDER_SYNC_LIMIT } from '../shared/orderSync';
import { parsePaymentPortions } from '../shared/paymentPortions';
import { loadServerUnpaidReservations } from './stockReservation';
import {
  createSelfOrderSessionToken,
  SELF_ORDER_SESSION_TTL_MS,
  hashSelfOrderSessionToken,
  verifySelfOrderSessionToken,
} from './selfOrderSessionToken';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDER_STATUSES = new Set(['NEW', 'COOKING', 'READY', 'COMPLETED', 'CANCELLED']);
const PAYMENT_METHODS = new Set(['CASH', 'QRIS', 'DEBIT', 'TRANSFER']);
const ONLINE_MERCHANT_CHANNELS = new Set(['GRABFOOD', 'SHOPEEFOOD', 'GOFOOD']);
const DISCOUNT_TYPES = new Set(['NONE', 'STAFF_EATING', 'PROMO', 'VOUCHER', 'SERVICE_RECOVERY', 'OWNER_COMPLIMENTARY', 'OTHER']);

const normalizeMerchantChannel = (value: unknown): 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD' | undefined => {
  const upper = String(value || '').trim().toUpperCase();
  if (upper === 'GRAB' || upper === 'GRABFOOD') return 'GRABFOOD';
  if (upper === 'SHOPEE' || upper === 'SHOPEEFOOD') return 'SHOPEEFOOD';
  if (upper === 'GOJEK' || upper === 'GOFOOD') return 'GOFOOD';
  return undefined;
};

// Endpoint order adalah jalur baca tersibuk. Ambil hanya kolom yang dipetakan
// ke model klien; select('*') ikut mengirim tenant_id, terminal_id,
// client_request_id, version, inventory_deducted_at, dan kolom internal lain
// pada setiap snapshot/fallback tanpa pernah dipakai browser.
const ORDER_READ_FIELDS = 'id,order_number,daily_number,customer_name,table_id,order_type,subtotal_amount,discount_amount,tax_amount,total_amount,payment_method,payment_status,paid_amount,change_amount,status,created_at,updated_at,shift_id,created_shift_id,paid_shift_id,completed_shift_id,branch_id,cashier_name,source,notes,split_table_id,restaurant_tables!orders_table_id_fkey(number)';
const ORDER_ITEM_READ_FIELDS = 'id,order_id,menu_item_id,item_name,unit_price,quantity,notes,modifiers,kitchen_status,created_at';

export interface OrderRequestResult { status: number; data: unknown }
const fail = (status: number, error: string): OrderRequestResult => ({ status, data: { error } });

// Tagihan LUNAS (atau dibatalkan) = urusan meja selesai. Sebelumnya meja baru
// dilepas saat PAID *dan* COMPLETED, sehingga order lunas yang status dapurnya
// berhenti di NEW/COOKING/READY mengunci mejanya selamanya -- dan tidak ada
// jalan keluar, karena tombol "Selesai" kasir adalah dead code. Aturan ini
// menyamakan server dengan trigger finalize_paid_order_table_state
// (202612080059) dan dengan isOrderClosed() di CashierView.
const isBillSettled = (status: unknown, paymentStatus: unknown) =>
  String(paymentStatus || '').toUpperCase() === 'PAID'
  || String(status || '').toUpperCase() === 'CANCELLED';

// Status dapur dimiliki endpoint update-status (KDS), bukan jalur simpan order.
// Jalur simpan dulu menulis apa pun yang dikirim browser, sehingga menyimpan
// ulang sebuah hold order menegaskan kembali status LAMA yang dipegang tab
// kasir. Itulah yang membuat satu order menjadi COMPLETED permanen padahal
// belum pernah dibayar: item-nya diganti baru (kitchen_status PENDING)
// sementara COMPLETED yang basi ikut tertulis balik, dan karena
// isOrderClosed() hanya mengenal CANCELLED/PAID, order itu tidak pernah keluar
// dari antrean aktif sehingga bisa diedit lagi -- lingkaran yang menutup
// sendiri. Pola yang sama juga bisa memundurkan COOKING kembali ke NEW dari
// tab yang stale.
//
// Aturan sekarang: baris di database yang berwenang atas status dapur. Satu-
// satunya perubahan yang sah dari jalur simpan adalah menutup order ketika
// pembayarannya diselesaikan pada permintaan yang sama.
export const resolveSavedOrderStatus = (
  requested: unknown,
  paymentStatus: string,
  existingStatus: string,
): string => {
  const asked = ORDER_STATUSES.has(String(requested)) ? String(requested) : 'NEW';
  const settled = String(paymentStatus || '').toUpperCase() === 'PAID';
  if (!existingStatus) {
    // Order baru. POS "bayar sekarang" sah mengirim COMPLETED, tapi COMPLETED
    // tanpa pembayaran tidak punya arti -- mulai dari NEW.
    return asked === 'COMPLETED' && !settled ? 'NEW' : asked;
  }
  if (settled && asked === 'COMPLETED') return 'COMPLETED';
  // "Diterima kasir" tidak boleh mundur menjadi baru karena bill disimpan ulang.
  if (existingStatus === 'ACCEPTED') return 'ACCEPTED';
  return ORDER_STATUSES.has(existingStatus) ? existingStatus : asked;
};

// Sumber kebenaran tetap trigger di database; fungsi ini hanya menjaga hasil
// yang sama pada deployment yang triggernya belum diterapkan. Trigger (migrasi
// 081) mematikan meja saat lunas; READY di sini hanya bertahan bila kasir sudah
// mengaktifkan meja lagi untuk tamu berikutnya.
async function syncTableForOrder(
  admin: SupabaseClient,
  branchId: string,
  tableId: string,
  orderId: string,
  settled: boolean,
): Promise<{ error: unknown }> {
  const guard = `active_order_id.is.null,active_order_id.eq.${orderId}`;
  if (!settled) {
    const res = await admin.from('restaurant_tables')
      .update({ status: 'OCCUPIED', active_order_id: orderId })
      .eq('id', tableId).eq('branch_id', branchId).or(guard);
    return { error: res.error };
  }
  const { data: table } = await admin.from('restaurant_tables')
    .select('self_order_enabled')
    .eq('id', tableId).eq('branch_id', branchId).maybeSingle();
  const baseClear = table?.self_order_enabled === true
    ? { status: 'READY', self_order_enabled: true, active_order_id: null }
    : { status: 'DISABLED', self_order_enabled: false, active_order_id: null };
  let res = await admin.from('restaurant_tables')
    .update({ ...baseClear, self_order_session_token_hash: null, self_order_session_expires_at: null })
    .eq('id', tableId).eq('branch_id', branchId).or(guard);
  if ((res.error as any)?.code === '42703') {
    res = await admin.from('restaurant_tables')
      .update(baseClear)
      .eq('id', tableId).eq('branch_id', branchId).or(guard);
  }
  return { error: res.error };
}

const mapOrder = (row: any, items: any[] = []) => {
  let metadata: any = {};
  try { metadata = typeof row.notes === 'string' ? JSON.parse(row.notes) : {}; } catch { metadata = {}; }
  const subtotal = Number(row.subtotal_amount || 0);
  const discount = Number(row.discount_amount || 0);
  const storedDiscountType = String(metadata.discountType || '').toUpperCase();
  const discountType = DISCOUNT_TYPES.has(storedDiscountType)
    ? storedDiscountType
    : discount <= 0
      ? 'NONE'
      : subtotal > 0 && discount >= subtotal
        ? 'STAFF_EATING'
        : 'PROMO';
  const merchantChannel = normalizeMerchantChannel(metadata.merchantChannel || row.payment_method);
  const merchantOrderCode = typeof metadata.merchantOrderCode === 'string' && metadata.merchantOrderCode.trim()
    ? metadata.merchantOrderCode.trim()
    : undefined;
  const payments = row.payment_status === 'PAID' && !merchantChannel ? parsePaymentPortions(metadata) : [];
  const merchantGrossTotal = typeof metadata.merchantGrossTotal === 'number' && metadata.merchantGrossTotal > 0
    ? metadata.merchantGrossTotal
    : undefined;
  return ({
  id: row.id,
  orderNumber: row.order_number,
  dailyNumber: row.daily_number ?? undefined,
  customerName: row.customer_name || 'Guest',
  notes: metadata.customerNotes || undefined,
  tableNumber: merchantChannel ? '' : (row.restaurant_tables?.number || row.table_number || metadata.tableNumber || ''),
  type: merchantChannel ? 'TAKE_AWAY' : row.order_type,
  merchantChannel,
  merchantOrderCode,
  merchantGrossTotal,
  ...(typeof metadata.externalOrderId === 'string' && metadata.externalOrderId ? { externalOrderId: metadata.externalOrderId } : {}),
  ...(typeof metadata.merchantPinCode === 'string' && metadata.merchantPinCode ? { merchantPinCode: metadata.merchantPinCode } : {}),
  ...(typeof metadata.driverName === 'string' && metadata.driverName ? { driverName: metadata.driverName } : {}),
  ...(typeof metadata.driverPlate === 'string' && metadata.driverPlate ? { driverPlate: metadata.driverPlate } : {}),
  ...(typeof metadata.platformGrossAmount === 'number' ? { platformGrossAmount: metadata.platformGrossAmount } : {}),
  ...(typeof metadata.platformCommissionAmount === 'number' ? { platformCommissionAmount: metadata.platformCommissionAmount } : {}),
  ...(typeof metadata.platformNetPayout === 'number' ? { platformNetPayout: metadata.platformNetPayout } : {}),
  items: items.map((item) => ({
    id: item.id,
    menuId: item.menu_item_id || '',
    menuName: item.item_name,
    price: Number(item.unit_price || 0),
    quantity: Number(item.quantity || 0),
    category: item.category || 'MAKANAN',
    notes: item.notes || undefined,
    selectedCondiments: Array.isArray(item.modifiers) ? item.modifiers : [],
    status: item.kitchen_status || 'PENDING',
  })),
  subtotal,
  tax: Number(row.tax_amount || 0),
  discount,
  discountType,
  total: Number(row.total_amount || 0),
  paymentMethod: merchantChannel || row.payment_method || metadata.paymentMethod || undefined,
  ...(payments.length ? { payments } : {}),
  ...(row.split_table_id ? { isSplitBill: true } : {}),
  paymentStatus: row.payment_status === 'PAID' ? 'PAID' : 'UNPAID',
  cashPaid: row.paid_amount == null ? metadata.cashPaid ?? undefined : Number(row.paid_amount),
  change: row.change_amount == null ? metadata.change ?? undefined : Number(row.change_amount),
  status: row.status === 'ACCEPTED' ? 'NEW' : row.status,
  isAccepted: row.status === 'ACCEPTED',
  createdAt: row.created_at,
  // Jam SERVER — dipakai klien sebagai kursor sinkron inkremental agar tidak
  // bergantung jam perangkat (jam tablet yang meleset bisa membuat order terlewat).
  updatedAt: row.updated_at || row.created_at,
  shiftId: row.shift_id || metadata.shiftId || '',
  createdShiftId: row.created_shift_id || row.shift_id || metadata.shiftId || undefined,
  paidShiftId: row.paid_shift_id || undefined,
  completedShiftId: row.completed_shift_id || undefined,
  branchId: row.branch_id,
  cashierName: row.cashier_name || metadata.cashierName || 'Staff',
  source: row.source,
  condimentsEnabled: metadata.condimentsEnabled !== false,
  syncStatus: 'SYNCED',
  });
};

async function getActor(accessToken: string, branchId: string, admin: SupabaseClient, cacheTtlMs: number) {
  const actor = await resolveBranchActor(admin, accessToken, branchId, cacheTtlMs);
  if (!actor) return null;
  return { id: actor.userId, tenantId: actor.tenantId, name: actor.displayName, role: actor.role };
}

// summary=true melewati pengambilan order_items (payload jauh lebih kecil) —
// dipakai dashboard owner yang hanya butuh agregat total/status, bukan detail item.
type OrderReadRow = { id: string; created_at: string; order_items?: any[]; [column: string]: any };

// Order lunas yang dapurnya tidak pernah menandai COMPLETED tidak pernah keluar
// dari snapshot bootstrap: 523 dari 10.062 order (5%) sudah menumpuk, dan tiap
// kasir membuka aplikasi server menyeret semuanya kembali -- 524 baris, hanya 7
// di antaranya dibuat hari itu, dan jumlahnya tumbuh selamanya.
//
// Tagihan yang BELUM lunas tetap diambil berapa pun umurnya: itu bill yang
// benar-benar terbuka dan wajib terlihat kasir sampai dibayar. Yang dibatasi
// hanya order LUNAS yang dapurnya belum selesai, karena order lunas dari bulan
// lalu sudah pasti bukan pekerjaan dapur hari ini. Riwayat lengkap tetap ada
// lewat jalur laporan (reportRange).
const KITCHEN_BACKLOG_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const kitchenBacklogSince = () => new Date(Date.now() - KITCHEN_BACKLOG_WINDOW_MS).toISOString();

async function readOrders(
  branchId: string,
  admin: SupabaseClient,
  orderId?: string,
  summary = false,
  since?: string,
  reportRange?: { from: string; to: string; offset: number; limit: number },
  auditShiftId?: string,
  orderIds?: string[],
) {
  // Embed melalui FK agar header dan item berasal dari satu snapshot/query.
  // Summary tetap tidak membaca item. Urutan item dipertahankan untuk tiket.
  const select: string = summary ? ORDER_READ_FIELDS
    : `${ORDER_READ_FIELDS},order_items!order_items_order_id_fkey(${ORDER_ITEM_READ_FIELDS})`;
  const query = () => {
    const builder = admin.from('orders').select<string, OrderReadRow>(select).eq('branch_id', branchId);
    return summary ? builder : builder.order('created_at', { referencedTable: 'order_items', ascending: true });
  };
  let rows: OrderReadRow[] = [];
  if (orderIds) {
    const { data, error } = await query().in('id', orderIds);
    if (error) throw error;
    rows = data || [];
  } else if (orderId) {
    const { data, error } = await query().eq('id', orderId).limit(1);
    if (error) throw error;
    rows = data || [];
  } else if (reportRange) {
    const { data, error } = await query()
      .gte('created_at', reportRange.from)
      .lt('created_at', reportRange.to)
      .order('created_at', { ascending: false })
      .range(reportRange.offset, reportRange.offset + reportRange.limit - 1);
    if (error) throw error;
    rows = data || [];
  } else if (auditShiftId) {
    // Audit kas mengikuti saat pembayaran/void dicatat, bukan created_at.
    // Ini menjaga rekonsiliasi apabila sebuah bill ditutup pada shift berikutnya.
    const { data, error } = await query()
      .or(`paid_shift_id.eq.${auditShiftId},completed_shift_id.eq.${auditShiftId}`)
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    rows = data || [];
  } else if (since) {
    // SINKRON INKREMENTAL: hanya order yang berubah sejak sinkron terakhir.
    // Menghindari mengunduh ulang 150 order + item (~300KB) tiap 120 detik.
    const { data, error } = await query()
      .gt('updated_at', since)
      .order('updated_at', { ascending: false })
      .limit(INCREMENTAL_ORDER_SYNC_LIMIT);
    if (error) throw error;
    rows = data || [];
  } else {
    const [{ data: recent, error: recentError }, { data: openLifecycle, error: openError }] = await Promise.all([
      query().order('created_at', { ascending: false }).limit(150),
      query()
        .neq('status', 'CANCELLED')
        .or(`payment_status.neq.PAID,and(status.neq.COMPLETED,created_at.gte."${kitchenBacklogSince()}")`)
        .order('created_at', { ascending: false }),
    ]);
    if (recentError || openError) throw recentError || openError;
    const unique = new Map<string, OrderReadRow>();
    [...(openLifecycle || []), ...(recent || [])].forEach((row) => unique.set(row.id, row));
    // Riwayat kasir harus sama dengan Riwayat Shift: order shift berjalan yang
    // lebih tua dari 150 terbaru (shift ramai, bill lama baru lunas) ikut dimuat.
    if (recent && recent.length >= 150) {
      const { data: shift } = await admin.from('cashier_shifts').select('id')
        .eq('branch_id', branchId).in('status', ['OPEN', 'HANDOVER'])
        .order('opened_at', { ascending: false }).limit(1).maybeSingle();
      if (shift?.id) {
        const { data: olderInShift, error: shiftError } = await query()
          .or(`paid_shift_id.eq.${shift.id},completed_shift_id.eq.${shift.id}`)
          .lt('created_at', recent[recent.length - 1].created_at)
          .order('created_at', { ascending: false });
        if (shiftError) throw shiftError;
        (olderInShift || []).forEach((row) => unique.set(row.id, row));
      }
    }
    rows = [...unique.values()].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }
  return rows.map((row) => mapOrder(row, summary ? [] : (row.order_items || [])));
}

const isWholeAmount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

async function settleOrders(admin: SupabaseClient, branchId: string, actorId: string, payload: any): Promise<OrderRequestResult> {
  const bills: any[] = Array.isArray(payload.orders) ? payload.orders : [];
  const tenders: any[] = Array.isArray(payload.tenders) ? payload.tenders : [];
  const ids = bills.map((bill) => String(bill?.id || ''));
  if (!UUID_PATTERN.test(String(payload.shiftId || ''))) return fail(400, 'ID shift pembayaran tidak valid');
  if (!bills.length || bills.length > 20 || ids.some((id) => !UUID_PATTERN.test(id)) || new Set(ids).size !== ids.length
    || bills.some((bill) => !isWholeAmount(bill.expectedTotal))) return fail(400, 'Daftar tagihan tidak valid');
  if (!tenders.length || tenders.length > 10
    || tenders.some((tender) => !PAYMENT_METHODS.has(tender?.method) || !isWholeAmount(tender.amount) || !isWholeAmount(tender.paid))) {
    return fail(400, 'Rincian pembayaran tidak valid');
  }

  // Pesanan online dicatat sebagai penghasilan merchant, bukan uang kasir.
  const { data: rows, error: readError } = await admin.from('orders').select('id,notes').eq('branch_id', branchId).in('id', ids);
  if (readError) return fail(500, 'Tagihan gagal dibaca. Coba lagi.');
  for (const row of rows || []) {
    let channel: unknown;
    try { channel = JSON.parse(row.notes || '{}')?.merchantChannel; } catch { channel = undefined; }
    if (normalizeMerchantChannel(channel)) return fail(400, 'Pesanan online merchant dibayar sendiri, tidak bisa digabung atau dibagi.');
  }

  const { error } = await admin.rpc('settle_orders', {
    p_branch_id: branchId,
    p_shift_id: payload.shiftId,
    p_request_id: payload.requestId,
    p_orders: bills.map((bill) => ({ id: bill.id, expected_total: bill.expectedTotal })),
    p_tenders: tenders.map(({ method, amount, paid }) => ({ method, amount, paid })),
    p_cashier_user_id: actorId,
  });
  if (error) {
    const message = String(error.message || '');
    if (message.includes('ORDER_CHANGED')) return fail(409, 'Isi tagihan baru saja berubah. Periksa totalnya lalu bayar lagi.');
    if (message.includes('ORDER_LOCKED')) return fail(409, 'Salah satu tagihan sudah lunas atau dibatalkan. Belum ada yang diproses.');
    if (message.includes('ORDER_NOT_FOUND')) return fail(404, 'Salah satu tagihan tidak ditemukan. Belum ada yang diproses.');
    if (message.includes('SHIFT_CLOSED')) return fail(409, 'Shift sudah berganti. Shift dimuat ulang, silakan coba lagi.');
    if (message.includes('TENDER_') || message.includes('SETTLE_INVALID')) return fail(400, 'Jumlah pembayaran tidak sama dengan total tagihan.');
    return fail(500, 'Pembayaran gagal diproses. Belum ada tagihan yang dilunasi.');
  }
  try {
    const saved = await readOrders(branchId, admin, undefined, false, undefined, undefined, undefined, ids);
    return { status: 200, data: saved };
  } catch {
    return fail(500, 'Pembayaran SUDAH tersimpan, tetapi datanya gagal dibaca ulang. Jangan tagih ulang, cek Riwayat.');
  }
}

async function splitOrder(
  admin: SupabaseClient,
  branchId: string,
  actor: { id: string; name: string },
  payload: any,
): Promise<OrderRequestResult> {
  const orderId = String(payload.orderId || '');
  const items: any[] = Array.isArray(payload.items) ? payload.items : [];
  const seen: string[] = Array.isArray(payload.expectedItemIds) ? payload.expectedItemIds.map(String) : [];
  if (!UUID_PATTERN.test(orderId)) return fail(400, 'ID pesanan tidak valid');
  if (!items.length || items.length > 200 || seen.length > 200 || seen.some((id) => !UUID_PATTERN.test(id))
    || items.some((item) => !UUID_PATTERN.test(String(item?.id || '')) || !isWholeAmount(item.quantity) || item.quantity < 1)) {
    return fail(400, 'Pilih porsi yang akan dipisah');
  }
  const { data: source, error: readError } = await admin.from('orders').select('notes').eq('id', orderId).eq('branch_id', branchId).maybeSingle();
  if (readError) return fail(500, 'Tagihan gagal dibaca. Coba lagi.');
  let channel: unknown;
  try { channel = JSON.parse(source?.notes || '{}')?.merchantChannel; } catch { channel = undefined; }
  if (normalizeMerchantChannel(channel)) return fail(400, 'Pesanan online merchant tidak bisa dipisah.');

  const { data: newId, error } = await admin.rpc('split_order', {
    p_order_id: orderId,
    p_branch_id: branchId,
    p_request_id: payload.requestId,
    p_order_number: `POS-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    p_items: items.map(({ id, quantity }) => ({ id, quantity })),
    p_expected_item_ids: seen,
    p_customer_name: String(payload.customerName || '').trim().slice(0, 100) || null,
    p_actor_user_id: actor.id,
    p_cashier_name: actor.name,
  });
  if (error || !newId) {
    const message = String(error?.message || '');
    if (message.includes('ORDER_CHANGED')) return fail(409, 'Isi pesanan baru saja berubah. Periksa lalu pisahkan lagi.');
    if (message.includes('ORDER_LOCKED')) return fail(409, 'Pesanan ini sudah lunas atau dibatalkan.');
    if (message.includes('ORDER_NOT_FOUND')) return fail(404, 'Pesanan tidak ditemukan');
    if (message.includes('SPLIT_INVALID')) return fail(400, 'Sisakan minimal satu porsi di tagihan asal.');
    return fail(500, 'Tagihan gagal dipisah. Tidak ada yang berubah.');
  }
  try {
    const orders = await readOrders(branchId, admin, undefined, false, undefined, undefined, undefined, [orderId, String(newId)]);
    return { status: 200, data: { original: orders.find((order) => order.id === orderId), split: orders.find((order) => order.id === newId) } };
  } catch {
    return fail(500, 'Tagihan sudah dipisah, tetapi gagal dibaca ulang. Buka dari antrean.');
  }
}

export async function handleOrderRequest(
  method: string,
  payload: any,
  accessToken: string,
  admin: SupabaseClient,
): Promise<OrderRequestResult> {
  if (!['GET', 'POST', 'PATCH'].includes(method)) return fail(405, 'Method not allowed');
  const branchId = String(payload.branchId || '');
  if (!UUID_PATTERN.test(branchId)) return fail(400, 'Outlet tidak valid');
  // Only GET uses the tiny shared cache. Checkout, payment, and status changes
  // always verify the session and membership directly against Supabase.
  const actor = await getActor(
    accessToken,
    branchId,
    admin,
    method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
  );

  if (method === 'GET') {
    const orderId = payload.orderId ? String(payload.orderId) : undefined;
    // Batch realtime hanya untuk terminal terautentikasi; jangan memperluas
    // akses tracking publik satu order menjadi akses daftar order.
    let orderIds: string[] | undefined;
    if (payload.orderIds !== undefined) {
      if (!actor) return fail(401, 'Sesi telah berakhir');
      const ids: string[] = typeof payload.orderIds === 'string' ? payload.orderIds.split(',') : [];
      if (!ids.length || ids.length > 8 || ids.some((id) => !UUID_PATTERN.test(id))) {
        return fail(400, 'Batch pesanan harus berisi 1 sampai 8 UUID');
      }
      if (orderId || payload.since || payload.from || payload.to || payload.shiftId) {
        return fail(400, 'Filter batch pesanan tidak dapat digabung dengan filter lain');
      }
      orderIds = [...new Set(ids)];
    }
    if (!actor && (!orderId || !UUID_PATTERN.test(orderId))) return fail(401, 'Sesi telah berakhir');
    const summary = payload.summary === '1' || payload.summary === true || payload.summary === 'true';
    const since = typeof payload.since === 'string' && payload.since ? payload.since : undefined;
    const auditShiftId = typeof payload.shiftId === 'string' ? payload.shiftId : undefined;
    if (auditShiftId && !UUID_PATTERN.test(auditShiftId)) return fail(400, 'ID shift tidak valid');
    if (auditShiftId && !['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(actor?.role || '')) {
      // Kasir boleh membuka rincian shift yang ia buka/tutup, sama seperti daftarnya.
      const { data: ownShift } = actor?.role === 'KASIR'
        ? await admin.from('cashier_shifts').select('id').eq('id', auditShiftId).eq('branch_id', branchId)
          .or(`opened_by.eq.${actor.id},closed_by.eq.${actor.id}`).maybeSingle()
        : { data: null };
      if (!ownShift) return fail(403, 'Role tidak memiliki akses audit shift');
    }
    const reportRangeRequested = typeof payload.from === 'string' || typeof payload.to === 'string';
    const from = typeof payload.from === 'string' ? new Date(payload.from) : null;
    const to = typeof payload.to === 'string' ? new Date(payload.to) : null;
    const hasReportRange = Boolean(from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && from < to);
    if (reportRangeRequested && !hasReportRange) return fail(400, 'Rentang tanggal laporan tidak valid');
    if (hasReportRange && !['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(actor?.role || '')) {
      return fail(403, 'Role tidak memiliki akses laporan historis');
    }
    const reportPage = Math.max(0, Math.min(100, Number.parseInt(String(payload.page || '0'), 10) || 0));
    const reportPageSize = Math.max(1, Math.min(500, Number.parseInt(String(payload.pageSize || '500'), 10) || 500));
    try {
      const orders = await readOrders(branchId, admin, orderId, summary, since, hasReportRange ? {
        from: from!.toISOString(),
        to: to!.toISOString(),
        offset: reportPage * reportPageSize,
        limit: reportPageSize,
      } : undefined, auditShiftId, orderIds);
      if (!actor && orders[0]) {
        // HP tamu tidak memerlukan identitas kasir dan shift.
        const { cashierName: _cashier, shiftId: _shift, createdShiftId: _created, paidShiftId: _paid, completedShiftId: _completed, ...publicOrder } = orders[0];
        return { status: 200, data: publicOrder };
      }
      return { status: 200, data: orderId ? (orders[0] || null) : orders };
    } catch {
      return fail(500, 'Pesanan tidak dapat dimuat');
    }
  }

  if (method === 'PATCH') {
    if (!actor) return fail(401, 'Sesi telah berakhir');

    // ========================================================================
    // P0 — PAY ORDER: Immutable payment snapshot via finalize_order_payment
    // ========================================================================
    if (payload.action === 'PAY') {
      // Validate payment parameters
      if (!UUID_PATTERN.test(String(payload.orderId || ''))) {
        return fail(400, 'ID pesanan tidak valid');
      }
      const requestedMethod = String(payload.paymentMethod || '').trim().toUpperCase();
      const payMerchant = normalizeMerchantChannel(payload.merchantChannel || requestedMethod);
      if (!payMerchant && !PAYMENT_METHODS.has(requestedMethod)) {
        return fail(400, 'Metode pembayaran tidak valid');
      }
      if (!UUID_PATTERN.test(String(payload.paidShiftId || ''))) {
        return fail(400, 'ID shift pembayaran tidak valid');
      }

      // Role check: SUPER_OWNER, OWNER, MANAGER, ADMIN, KASIR
      const paymentRoles = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR']);
      if (!paymentRoles.has(actor.role)) {
        return fail(403, 'Role tidak memiliki izin untuk memproses pembayaran');
      }

      const paidAmount = Math.floor(Number(payload.paidAmount) || 0);
      if (!Number.isFinite(paidAmount) || paidAmount < 0) {
        return fail(400, 'Jumlah pembayaran tidak valid');
      }

      // Bila order tersimpan dibayar sebagai Online Merchant (Grab/Shopee/Gojek),
      // pastikan order_type = TAKE_AWAY (agar stok kemasan ikut dipotong oleh
      // deduct_order_inventory) dan metadata merchant tersimpan sebelum finalisasi.
      let expectedTotal = typeof payload.expectedTotal === 'number' && Number.isFinite(payload.expectedTotal)
        ? Math.round(payload.expectedTotal)
        : null;
      const orderChanged = () => fail(409, 'Isi pesanan baru saja berubah. Periksa totalnya lalu tekan Bayar lagi.');
      if (payMerchant) {
        const { data: preOrder, error: preOrderError } = await admin.from('orders')
          .select('payment_status,notes,total_amount')
          .eq('id', payload.orderId)
          .eq('branch_id', branchId)
          .maybeSingle();
        if (preOrderError) return fail(500, 'Pesanan gagal dibaca. Coba lagi.');
        if (preOrder && preOrder.payment_status !== 'PAID') {
          if (expectedTotal !== null && expectedTotal !== Number(preOrder.total_amount)) return orderChanged();
          let prevMeta: Record<string, unknown> = {};
          try { prevMeta = typeof preOrder.notes === 'string' ? JSON.parse(preOrder.notes) : {}; } catch { prevMeta = {}; }
          const grossOverride = Math.floor(Number(payload.merchantGrossTotal) || 0);
          const nextMeta = {
            ...prevMeta,
            merchantChannel: payMerchant,
            paymentMethod: payMerchant,
            tableNumber: null,
            ...(payload.merchantOrderCode ? { merchantOrderCode: String(payload.merchantOrderCode).trim().slice(0, 60) } : {}),
            ...(grossOverride > 0 ? { merchantGrossTotal: grossOverride } : {}),
          };
          if (expectedTotal !== null && grossOverride > 0) expectedTotal = grossOverride;
          const { error: merchantError } = await admin.from('orders').update({
            order_type: 'TAKE_AWAY',
            table_id: null,
            notes: JSON.stringify(nextMeta),
            ...(grossOverride > 0 ? { total_amount: grossOverride } : {}),
          }).eq('id', payload.orderId).eq('branch_id', branchId).neq('payment_status', 'PAID');
          if (merchantError) return fail(500, 'Data pesanan online gagal disimpan. Pembayaran belum diproses.');
        }
      }

      // Simpan 'TRANSFER' ke kolom DB agar kompatibel penuh dengan constraint
      // finalize_order_payment / payments.method tanpa perlu migrasi SQL baru.
      const dbPaymentMethod = payMerchant ? 'TRANSFER' : requestedMethod;

      // Call finalize_order_payment RPC
      const { data: paymentResult, error: paymentError } = await admin.rpc(
        'finalize_order_payment',
        {
          p_order_id: payload.orderId,
          p_branch_id: branchId,
          p_payment_method: dbPaymentMethod,
          p_paid_amount: paidAmount,
          p_paid_shift_id: payload.paidShiftId,
          p_cashier_user_id: actor.id,
          p_expected_total: expectedTotal,
        },
      );

      if (paymentError) {
        return fail(500, `Pembayaran gagal: ${paymentError.message}`);
      }

      if (!paymentResult?.success) {
        if (paymentResult?.error === 'ORDER_CHANGED') return orderChanged();
        const errorMsg = paymentResult?.error || 'Pembayaran pesanan gagal diproses';
        return fail(400, errorMsg);
      }

      // Fetch updated order after payment
      try {
        const orders = await readOrders(branchId, admin, payload.orderId);
        return {
          status: paymentResult.idempotent ? 200 : 200,
          data: orders[0] || null,
        };
      } catch {
        return fail(500, 'Pembayaran berhasil tetapi pesanan gagal dibaca ulang');
      }
    }

    // ========================================================================
    // SETTLE: bagi metode dan/atau gabung beberapa tagihan, semua atau tidak sama sekali.
    // SPLIT : pindahkan sebagian porsi ke tagihan baru.
    // ========================================================================
    if (payload.action === 'SETTLE' || payload.action === 'SPLIT') {
      if (!['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'].includes(actor.role)) {
        return fail(403, 'Role tidak memiliki izin untuk memproses pembayaran');
      }
      if (!UUID_PATTERN.test(String(payload.requestId || ''))) return fail(400, 'Permintaan tidak valid. Muat ulang lalu coba lagi.');
      return payload.action === 'SETTLE'
        ? settleOrders(admin, branchId, actor.id, payload)
        : splitOrder(admin, branchId, actor, payload);
    }

    // ========================================================================
    // Terima pesanan pelanggan: NEW -> ACCEPTED. Inilah yang ditunggu layar tamu.
    // Dapur tidak menunggu langkah ini; menekan "Mulai" juga berarti diterima.
    // ========================================================================
    if (payload.action === 'ACCEPT') {
      if (!UUID_PATTERN.test(String(payload.orderId || ''))) return fail(400, 'ID pesanan tidak valid');
      if (!['KITCHEN', 'SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'].includes(actor.role)) {
        return fail(403, 'Role tidak memiliki izin menerima pesanan');
      }
      // Total yang dilihat petugas ikut dicocokkan: bila pelanggan menambah item
      // tepat sebelum tombol ditekan, tambahannya tidak boleh dianggap diterima.
      let update = admin.from('orders').update({ status: 'ACCEPTED' })
        .eq('id', payload.orderId).eq('branch_id', branchId).eq('status', 'NEW')
        .in('source', ['SELF_ORDER', 'MERCHANT_API']);
      if (typeof payload.expectedTotal === 'number' && Number.isFinite(payload.expectedTotal)) {
        update = update.eq('total_amount', Math.round(payload.expectedTotal));
      }
      const { error: acceptError } = await update;
      if (acceptError) return fail(500, 'Pesanan gagal diterima. Coba lagi.');
      let accepted: ReturnType<typeof mapOrder> | undefined;
      try { [accepted] = await readOrders(branchId, admin, payload.orderId); } catch { return fail(500, 'Status pesanan gagal dibaca ulang. Coba lagi.'); }
      if (!accepted) return fail(404, 'Pesanan tidak ditemukan');
      if (accepted.status === 'CANCELLED') return fail(409, 'Pesanan ini sudah dibatalkan');
      if (accepted.status === 'NEW' && !accepted.isAccepted && accepted.source !== 'POS') {
        return fail(409, 'Isi pesanan baru saja berubah. Periksa lagi lalu tekan Terima.');
      }
      return { status: 200, data: accepted };
    }

    // ========================================================================
    // Kitchen Status Updates (COOKING, READY, COMPLETED, CANCELLED)
    // ========================================================================
    if (!UUID_PATTERN.test(String(payload.orderId || '')) || !ORDER_STATUSES.has(payload.status)) {
      return fail(400, 'Status pesanan tidak valid');
    }

    const kitchenRoles = new Set(['KITCHEN', 'SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR']);
    if (!kitchenRoles.has(actor.role)) return fail(403, 'Role tidak memiliki izin memperbarui status dapur');

    // Pembatalan bukan sekadar ganti status: stok dikembalikan, pembayaran
    // ditandai refund, dan peristiwanya dicatat — semuanya dalam satu transaksi.
    if (payload.status === 'CANCELLED') {
      if (!['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(actor.role)) {
        return fail(403, 'Pembatalan membutuhkan persetujuan Manager atau Owner');
      }
      const voidShiftId = UUID_PATTERN.test(String(payload.shiftId || '')) ? String(payload.shiftId) : null;
      let { error: voidError } = await admin.rpc('void_order', {
        p_order_id: payload.orderId,
        p_branch_id: branchId,
        p_reason: payload.reason ? String(payload.reason).slice(0, 500) : null,
        p_actor_user_id: actor.id,
        p_request_id: null,
        p_shift_id: voidShiftId,
      });
      // Kompatibilitas singkat selama migrasi p_shift_id belum diterapkan di database.
      if (voidError && voidShiftId) {
        ({ error: voidError } = await admin.rpc('void_order', {
          p_order_id: payload.orderId,
          p_branch_id: branchId,
          p_reason: payload.reason ? String(payload.reason).slice(0, 500) : null,
          p_actor_user_id: actor.id,
          p_request_id: null,
        }));
        if (!voidError) {
          await admin.from('orders').update({ completed_shift_id: voidShiftId })
            .eq('id', payload.orderId).eq('branch_id', branchId).is('completed_shift_id', null);
        }
      }
      if (voidError) return fail(500, 'Pembatalan pesanan gagal diproses');
      return { status: 200, data: { success: true } };
    }

    // Item yang terlihat di layar koki. Filter stasiun hanya menyelesaikan bagiannya,
    // dan tambahan tamu yang belum tampil tidak ikut ditandai selesai.
    const itemIds = Array.isArray(payload.itemIds)
      ? payload.itemIds.map(String).filter((id: string) => UUID_PATTERN.test(id)).slice(0, 200)
      : [];
    const { data: progress, error: progressError } = await admin.rpc('set_kitchen_progress', {
      p_order_id: payload.orderId,
      p_branch_id: branchId,
      p_status: payload.status,
      p_item_ids: itemIds.length ? itemIds : null,
      p_shift_id: UUID_PATTERN.test(String(payload.shiftId || '')) ? String(payload.shiftId) : null,
    });
    if (progressError) {
      const message = String(progressError.message || '');
      if (message.includes('KITCHEN_NOT_FOUND')) return fail(404, 'Pesanan tidak ditemukan');
      if (message.includes('KITCHEN_CANCELLED')) return fail(409, 'Pesanan yang dibatalkan tidak dapat diubah');
      if (message.includes('KITCHEN_FINAL')) return fail(409, 'Pesanan lunas yang sudah selesai tidak dapat dibuka kembali');
      if (message.includes('KITCHEN_ITEMS_CHANGED')) return fail(409, 'Isi pesanan baru saja berubah. Periksa tiketnya lalu tekan lagi.');
      if (message.includes('KITCHEN_INVALID_STATUS')) return fail(400, 'Status pesanan tidak valid');
      return fail(500, 'Status pesanan gagal diperbarui');
    }
    return { status: 200, data: { success: true, ...(progress as object) } };
  }

  const input = payload.order;
  if (!input || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 60) return fail(400, 'Isi pesanan tidak valid');
  const source = input.source === 'SELF_ORDER' ? 'SELF_ORDER' : 'POS';
  const condimentsEnabled = source === 'SELF_ORDER' || input.condimentsEnabled !== false;
  if (source === 'POS' && !actor) return fail(401, 'Sesi telah berakhir');
  if (source === 'POS' && actor && !['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'].includes(actor.role)) {
    return fail(403, 'Role tidak memiliki izin membuat atau membayar order POS');
  }
  const { data: branch } = await admin.from('branches').select('tenant_id,is_active').eq('id', branchId).maybeSingle();
  if (!branch?.is_active || (actor && actor.tenantId !== branch.tenant_id)) return fail(403, 'Outlet tidak aktif');

  // Resolve idempotency BEFORE checking current table availability. A successful
  // self-order can already have changed the table to OCCUPIED while the HTTP
  // response was lost. Retrying the same client UUID must return the original
  // order instead of being rejected as a second order.
  // Kunci idempotensi diturunkan LEBIH AWAL karena dipakai dua kali: untuk
  // menyelesaikan percobaan ulang di sini, dan sebagai client_request_id saat
  // checkout. Keduanya WAJIB memakai kunci yang sama. Sebelumnya blok ini hanya
  // jalan bila input.id berupa UUID -- yang tidak pernah terjadi pada order baru
  // -- sehingga penjaga 'pesanan lunas dikunci' di bawah terlewat dan percobaan
  // ulang bisa menimpa order yang sudah dibayar.
  const requestKey = UUID_PATTERN.test(String(input.clientRequestId || ''))
    ? String(input.clientRequestId)
    : UUID_PATTERN.test(String(input.id || ''))
      ? String(input.id)
      : '';
  let existingOrderId = '';
  let existingStatus = '';
  let matchedByRequest = false;
  let splitTableId = '';
  if (requestKey) {
    const hasStoredId = UUID_PATTERN.test(String(input.id || ''));
    const [{ data: byId }, { data: byRequest }] = await Promise.all([
      hasStoredId
        ? admin.from('orders').select('id,status,payment_status,source,split_table_id').eq('id', input.id).eq('branch_id', branchId).maybeSingle()
        : Promise.resolve({ data: null }),
      admin.from('orders').select('id,status,payment_status,source,split_table_id').eq('tenant_id', branch.tenant_id).eq('branch_id', branchId).eq('client_request_id', requestKey).maybeSingle(),
    ]);
    existingOrderId = byId?.id || byRequest?.id || '';
    const existingOrder = byId || byRequest;
    matchedByRequest = !byId && Boolean(byRequest) && UUID_PATTERN.test(String(input.clientRequestId || ''));
    existingStatus = String(existingOrder?.status || '');
    splitTableId = String(existingOrder?.split_table_id || '');
    // Kasir yang menyimpan bill self-order jelas sudah menanganinya.
    if (source === 'POS' && existingStatus === 'NEW' && existingOrder?.source === 'SELF_ORDER') existingStatus = 'ACCEPTED';
    // Konten order yang sudah lunas merupakan snapshot transaksi. UI kasir
    // menguncinya, dan API juga wajib menolak klien lama/stale yang mencoba
    // mengganti item, meja, diskon, atau catatan melalui checkout_order.
    // Cocok HANYA lewat client_request_id berarti terminal mengirim ulang
    // submission yang sama: jawaban pertama hilang di jaringan padahal
    // transaksinya sudah masuk. Kasir wajib diberi tahu itu, bukan pesan
    // 'terkunci' yang membuatnya mengira pembayaran gagal lalu menagih
    // pelanggan dua kali. Cocok lewat id order tersimpan tetap berarti klien
    // lama hendak mengubah order lunas, dan itu memang harus ditolak.
    const isSameSubmissionRetry = !byId && Boolean(byRequest);
    if (source === 'POS' && existingOrder?.payment_status === 'PAID') {
      return fail(409, isSameSubmissionRetry
        ? 'Pembayaran ini SUDAH berhasil diproses sebelumnya. Jangan tagih ulang — cek Riwayat pesanan.'
        : 'Pesanan lunas sudah dikunci dan tidak dapat diubah');
    }
    if (source === 'POS' && existingOrder?.status === 'CANCELLED') {
      return fail(409, 'Pesanan yang dibatalkan tidak dapat diubah');
    }
  }
  // Tablet yang baru bangun bisa masih memegang shift yang sudah ditutup; uangnya
  // akan masuk ke shift lama dan laci shift berjalan jadi tidak cocok.
  if (source === 'POS' && UUID_PATTERN.test(String(input.shiftId || ''))) {
    const { data: activeShift, error: shiftError } = await admin.from('cashier_shifts').select('id')
      .eq('id', input.shiftId).eq('branch_id', branchId).in('status', ['OPEN', 'HANDOVER']).maybeSingle();
    if (shiftError) return fail(500, 'Status shift gagal diperiksa. Coba lagi.');
    if (!activeShift) return fail(409, 'Shift sudah berganti. Shift dimuat ulang, silakan coba lagi.');
  }
  const appendToOrderId = source === 'SELF_ORDER' && UUID_PATTERN.test(String(input.appendToOrderId || ''))
    ? String(input.appendToOrderId)
    : '';
  const rawTableSessionToken = source === 'SELF_ORDER' && typeof input.tableSessionToken === 'string'
    ? input.tableSessionToken.trim()
    : '';

  if (source === 'SELF_ORDER' && existingOrderId && !appendToOrderId) {
    const orders = await readOrders(branchId, admin, existingOrderId);
    // Respons pertama hilang berarti HP pemesan juga tidak pernah menerima token
    // meja, sehingga tidak bisa menambah pesanan. Hanya pemegang clientRequestId
    // (UUID acak yang tidak pernah dikirim balik server) yang mendapat token baru.
    if (matchedByRequest) {
      const token = createSelfOrderSessionToken();
      const { data: reissued } = await admin.from('restaurant_tables')
        .update({
          self_order_session_token_hash: await hashSelfOrderSessionToken(token),
          self_order_session_expires_at: new Date(Date.now() + SELF_ORDER_SESSION_TTL_MS).toISOString(),
        })
        .eq('branch_id', branchId)
        .eq('active_order_id', existingOrderId)
        .eq('status', 'OCCUPIED')
        .select('id');
      if (reissued?.length) return { status: 200, data: { ...orders[0], selfOrderSessionToken: token } };
    }
    return { status: 200, data: orders[0] };
  }

  // Tambah pesanan yang diulang setelah respons hilang: item sudah masuk. Jawab
  // sebelum cek stok/meja, karena porsi terakhir memang sudah dipesan olehnya.
  if (appendToOrderId && requestKey) {
    const { data: appended } = await admin.from('self_order_append_requests')
      .select('order_id')
      .eq('tenant_id', branch.tenant_id)
      .eq('branch_id', branchId)
      .eq('client_request_id', requestKey)
      .maybeSingle();
    if (appended?.order_id === appendToOrderId) {
      const orders = await readOrders(branchId, admin, appendToOrderId);
      if (orders[0]) return { status: 200, data: orders[0] };
    }
  }

  let table: any = null;
  if (input.tableNumber) {
    let tableRes = await admin.from('restaurant_tables')
      .select('id,number,status,self_order_enabled,active_order_id,self_order_session_token_hash,self_order_session_expires_at')
      .eq('branch_id', branchId)
      .eq('number', String(input.tableNumber))
      .maybeSingle();
    if ((tableRes.error as any)?.code === '42703') {
      tableRes = await admin.from('restaurant_tables')
        .select('id,number,status,self_order_enabled,active_order_id')
        .eq('branch_id', branchId)
        .eq('number', String(input.tableNumber))
        .maybeSingle() as any;
    }
    table = tableRes.data;
  }

  let newSelfOrderSessionToken = '';
  let newSelfOrderSessionTokenHash = '';
  if (source === 'SELF_ORDER') {
    if (appendToOrderId) {
      if (!table || table.self_order_enabled !== true || table.status !== 'OCCUPIED' || table.active_order_id !== appendToOrderId) {
        return fail(409, `Tagihan Meja ${input.tableNumber || ''} sudah selesai atau tidak aktif. Silakan pindai ulang QR untuk pesanan baru.`);
      }
      const tokenValid = await verifySelfOrderSessionToken(
        rawTableSessionToken,
        table.self_order_session_token_hash,
        table.self_order_session_expires_at,
      );
      if (!tokenValid) {
        return fail(409, `Meja ${input.tableNumber || ''} sedang digunakan. Tambah pesanan hanya dapat dilakukan dari HP pemesan awal atau melalui kasir.`);
      }
      const { data: targetOrder } = await admin.from('orders')
        .select('id,status,payment_status')
        .eq('id', appendToOrderId)
        .eq('branch_id', branchId)
        .maybeSingle();
      if (!targetOrder || targetOrder.payment_status !== 'UNPAID' || targetOrder.status === 'CANCELLED') {
        return fail(409, 'Tagihan meja ini sudah lunas atau ditutup. Silakan buat pesanan baru.');
      }
    } else {
      // Per-table self_order_enabled + READY is the only self-order gate for initial orders.
      if (!table || table.self_order_enabled !== true || table.status !== 'READY') {
        return fail(409, table?.status === 'OCCUPIED'
          ? `Meja ${input.tableNumber || ''} sedang digunakan. Minta nomor meja lain kepada kasir.`
          : `Meja ${input.tableNumber || ''} belum diaktifkan untuk self-order. Silakan hubungi kasir.`);
      }
      newSelfOrderSessionToken = createSelfOrderSessionToken();
      newSelfOrderSessionTokenHash = await hashSelfOrderSessionToken(newSelfOrderSessionToken);
    }
  }

  // QR permanen per cabang tidak membawa token maupun nomor meja.
  // Gerbang self-order cukup: meja mengaktifkan self-order (self_order_enabled,
  // dikendalikan kasir per-meja/semua) dan cabang aktif — dicek di atas. Meja
  // yang dinonaktifkan kasir otomatis punya self_order_enabled=false → ditolak.

  // Self-order wajib memiliki shift kasir yang aktif di cabang. Bila shift kasir tutup,
  // pesanan ditolak untuk keamanan agar tidak ada yang memesan saat outlet tutup.
  let selfOrderShiftId = '';
  if (source === 'SELF_ORDER') {
    const since = new Date(Date.now() - 60_000).toISOString();
    const [{ count }, { data: activeShift }] = await Promise.all([
      admin.from('orders').select('id', { count: 'exact', head: true }).eq('branch_id', branchId).eq('table_id', table.id).eq('source', 'SELF_ORDER').gte('created_at', since),
      admin.from('cashier_shifts').select('id').eq('branch_id', branchId).in('status', ['OPEN', 'HANDOVER']).order('opened_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if ((count || 0) >= 5) return fail(429, 'Terlalu banyak pesanan. Tunggu sebentar lalu coba lagi.');
    if (!activeShift?.id) {
      return fail(403, 'Shift kasir di outlet ini sedang tutup. Self-order tidak dapat menerima pesanan saat shift tutup.');
    }
    selfOrderShiftId = String(activeShift.id);
  }

  const menuIds = [...new Set(input.items.map((item: any) => String(item.menuId || '')).filter((id: string) => UUID_PATTERN.test(id)))];
  // Saat kasir mengedit ulang hold order yang sudah ada (existingOrderId),
  // item lama milik order ITU SENDIRI dikecualikan dari reservasi agar tidak
  // dihitung dua kali. Untuk Tambah Pesanan Self-Order (appendToOrderId),
  // input.items hanya berisi item TAMBAHAN baru, jadi item lama tetap dihitung!
  const reservationExcludeId = source === 'POS' && existingOrderId ? existingOrderId : undefined;
  const [{ data: menus }, { data: groups }, { data: config }, { data: branchOrderConfig }, unpaidReservation, { data: previousItems }] = await Promise.all([
    menuIds.length ? admin.from('menu_items').select('id,name,category,price,is_available,stock_count').eq('branch_id', branchId).in('id', menuIds) : Promise.resolve({ data: [] }),
    admin.from('condiment_groups').select('id,name,required,min_select,max_select,target_categories').eq('branch_id', branchId).eq('is_active', true),
    admin.from('tenant_config').select('kds_config').eq('tenant_id', branch.tenant_id).maybeSingle(),
    admin.from('branch_operational_config').select('condiment_scopes').eq('branch_id', branchId).maybeSingle(),
    loadServerUnpaidReservations(admin, branchId, reservationExcludeId),
    reservationExcludeId
      ? admin.from('order_items').select('menu_item_id,quantity').eq('order_id', reservationExcludeId)
      : Promise.resolve({ data: [] }),
  ]);
  // Porsi yang sudah dipesan sebelum menunya habis tetap boleh disimpan dan
  // dibayar; hanya porsi TAMBAHAN yang ditolak.
  const previousQty = new Map<string, number>();
  for (const row of previousItems || []) {
    if (row.menu_item_id) previousQty.set(row.menu_item_id, (previousQty.get(row.menu_item_id) || 0) + Number(row.quantity || 0));
  }
  const groupIds = (groups || []).map((group) => group.id);
  const { data: options } = groupIds.length
    ? await admin.from('condiment_options').select('group_id,name,price,is_available').in('group_id', groupIds)
    : { data: [] };
  const menuMap = new Map((menus || []).map((menu) => [menu.id, menu]));
  const { data: ingredientStockRows } = menuIds.length
    ? await admin.from('menu_item_ingredients')
      .select('menu_item_id,raw_material_id,amount_needed,raw_materials(name,stock_quantity)')
      .in('menu_item_id', menuIds)
    : { data: [] };
  const ingredientsByMenu = new Map<string, any[]>();
  const recipeLinkedMenuIds = new Set<string>();
  const rawStock = new Map<string, { name: string; quantity: number }>();
  for (const row of ingredientStockRows || []) {
    const list = ingredientsByMenu.get(row.menu_item_id) || [];
    list.push(row);
    ingredientsByMenu.set(row.menu_item_id, list);
    if (row.raw_material_id) {
      recipeLinkedMenuIds.add(row.menu_item_id);
      const material = Array.isArray((row as any).raw_materials) ? (row as any).raw_materials[0] : (row as any).raw_materials;
      rawStock.set(row.raw_material_id, { name: material?.name || 'Bahan baku', quantity: Number(material?.stock_quantity || 0) });
    }
  }
  const requiredRawStock = new Map<string, number>();
  const previousRawStock = new Map<string, number>();
  for (const [menuId, quantity] of previousQty) {
    for (const ingredient of ingredientsByMenu.get(menuId) || []) {
      if (!ingredient.raw_material_id) continue;
      previousRawStock.set(ingredient.raw_material_id, (previousRawStock.get(ingredient.raw_material_id) || 0) + Number(ingredient.amount_needed || 0) * quantity);
    }
  }
  const askedQty = new Map<string, number>();
  const requestedMenuQuantities = new Map<string, { name: string; stockCount: number | null; qty: number }>();
  const groupMap = new Map((groups || []).map((group) => [String(group.name).trim().toLocaleLowerCase('id-ID'), group]));
  // Topping yang baru ditandai habis tetap dikenali untuk POS: bill yang sudah
  // memuatnya harus bisa disimpan dan dibayar. Self Order menolaknya.
  const optionPrice = new Map<string, number>();
  const unavailableOptions = new Set<string>();
  const availableOptionCount = new Map<string, number>();
  for (const option of options || []) {
    const key = `${option.group_id}:${String(option.name).trim().toLocaleLowerCase('id-ID')}`;
    if (option.is_available !== false) {
      optionPrice.set(key, Number(option.price || 0));
      unavailableOptions.delete(key);
      availableOptionCount.set(option.group_id, (availableOptionCount.get(option.group_id) || 0) + 1);
    } else if (!optionPrice.has(key)) {
      optionPrice.set(key, Number(option.price || 0));
      unavailableOptions.add(key);
    }
  }
  const scopes = (branchOrderConfig?.condiment_scopes || (config?.kds_config as any)?.condimentScopes || {}) as Record<string, {
    targetProductIds?: string[];
    targetProductNames?: string[];
    selfOrderRole?: 'NONE' | 'BROTH' | 'FILLING';
  }>;

  const normalizedItems: any[] = [];
  for (const item of input.items) {
    const dbMenu: any = menuMap.get(String(item.menuId || ''));
    // Self-order datang dari halaman QR publik TANPA login: harga wajib dari DB.
    // Tanpa penjagaan ini, menuId karangan jatuh ke fallback di bawah yang memakai
    // item.price dari browser, sehingga penelepon anonim bisa menetapkan harganya
    // sendiri. Terminal kasir tetap boleh memakai item manual (dicek di bawah).
    if (!dbMenu && source === 'SELF_ORDER') {
      return fail(400, `Menu ${item.menuName || ''} tidak dikenal`);
    }
    const menu: any = dbMenu || {
      id: String(item.menuId || 'custom'),
      name: String(item.menuName || 'Item').trim(),
      category: String(item.category || 'MAKANAN'),
      price: Number(item.price || 0),
      is_available: true
    };
    const isManual = /^(menu tambahan )?lain(ya|nya)$/i.test(String(menu.name).trim());
    if (isManual && source === 'SELF_ORDER') return fail(403, 'Item manual hanya tersedia di terminal kasir');
    const quantity = Math.max(1, Math.min(99, Math.floor(Number(item.quantity) || 1)));
    askedQty.set(menu.id, (askedQty.get(menu.id) || 0) + quantity);
    const isAdded = askedQty.get(menu.id)! > (previousQty.get(menu.id) || 0);
    if (menu.is_available === false && isAdded) {
      return fail(409, source === 'SELF_ORDER'
        ? `${menu.name} baru saja habis. Hapus dari keranjang lalu kirim lagi.`
        : `${menu.name} sedang ditandai habis. Hapus tambahannya, atau aktifkan lagi lewat ikon meja, tab Menu.`);
    }
    if (!recipeLinkedMenuIds.has(menu.id) && menu.stock_count !== null && menu.stock_count !== undefined) {
      const prevReq = requestedMenuQuantities.get(menu.id)?.qty || 0;
      const nextReq = prevReq + quantity;
      const reservedQty = unpaidReservation.reservedByMenuId.get(menu.id) || 0;
      const effectiveMenuStock = Math.max(0, Number(menu.stock_count) - reservedQty);
      if (effectiveMenuStock < nextReq && isAdded) {
        return fail(409, `Stok menu ${menu.name} tidak mencukupi (tersisa ${effectiveMenuStock} porsi, sebagian sedang dipesan meja lain)`);
      }
      requestedMenuQuantities.set(menu.id, { name: menu.name, stockCount: Number(menu.stock_count), qty: nextReq });
    }
    for (const ingredient of ingredientsByMenu.get(menu.id) || []) {
      if (!ingredient.raw_material_id) continue;
      requiredRawStock.set(
        ingredient.raw_material_id,
        (requiredRawStock.get(ingredient.raw_material_id) || 0) + Number(ingredient.amount_needed || 0) * quantity,
      );
    }
    const modifiers = Array.isArray(item.selectedCondiments) ? item.selectedCondiments : [];
    let extras = 0;
    const selectedGroupIds = new Set<string>();
    const normalizedMenuName = String(menu.name).toLocaleLowerCase('id-ID');
    for (const selection of modifiers) {
      const group: any = groupMap.get(String(selection.groupName || '').trim().toLocaleLowerCase('id-ID'));
      if (!group) return fail(400, `Grup condiment ${selection.groupName || ''} tidak valid`);
      const scope = scopes[group.id] || {};
      const applicable = Boolean(
        scope.targetProductIds?.includes(menu.id) ||
        scope.targetProductNames?.some((name) => normalizedMenuName.includes(String(name).toLocaleLowerCase('id-ID'))) ||
        (group.target_categories || []).includes('ALL') ||
        (group.target_categories || []).includes(menu.category)
      );
      const names = Array.isArray(selection.options)
        ? selection.options.map((name: unknown) => String(name || '').trim()).filter(Boolean)
        : [];
      // Grup condiment TANPA pilihan = kasir memang tidak memilih apa pun.
      // Abaikan seluruhnya supaya tidak ditolak lewat aturan minimum/berlaku;
      // kewajiban sudah diatur pengecekan "wajib dipilih" di bawah yang
      // menghormati saklar Topping. Tanpa ini, mematikan saklar Topping membuat
      // order yang membawa grup kosong gagal disimpan maupun dibayar.
      if (names.length === 0) continue;
      if (!applicable) return fail(400, `${group.name} tidak berlaku untuk menu ini`);
      if (names.length > Number(group.max_select || 1)) return fail(400, `Pilihan ${group.name} melebihi batas`);
      // Minimum pilihan hanya ditegakkan untuk Self Order (QR). Di POS kasir,
      // topping selalu opsional agar pembayaran tidak terblokir.
      if (source === 'SELF_ORDER' && names.length < Math.min(Number(group.min_select || 0), availableOptionCount.get(group.id) || 0)) {
        return fail(400, `${group.name} belum memenuhi jumlah pilihan minimum`);
      }
      if (names.length > 0) selectedGroupIds.add(group.id);
      for (const name of names) {
        const key = `${group.id}:${String(name).trim().toLocaleLowerCase('id-ID')}`;
        if (!optionPrice.has(key)) return fail(400, `Pilihan ${name} tidak tersedia`);
        if (source === 'SELF_ORDER' && unavailableOptions.has(key)) {
          return fail(409, `${name} baru saja habis. Ubah pilihan ${menu.name} lalu kirim lagi.`);
        }
        extras += optionPrice.get(key) || 0;
      }
    }
    for (const group of groups || []) {
      const scope = scopes[group.id] || {};
      const targetNames = scope.targetProductNames || [];
      const targetIds = scope.targetProductIds || [];
      const categoryTargets = group.target_categories || [];
      const applicable = targetIds.includes(menu.id) ||
        targetNames.some((name) => normalizedMenuName.includes(String(name).toLocaleLowerCase('id-ID'))) ||
        categoryTargets.includes('ALL') || categoryTargets.includes(menu.category);
      const configuredSelfOrderRole = scopes[group.id]?.selfOrderRole;
      const normalizedGroupName = String(group.name || '').trim().toLocaleUpperCase('id-ID');
      const selfOrderRole = configuredSelfOrderRole === 'BROTH' || configuredSelfOrderRole === 'FILLING'
        ? configuredSelfOrderRole
        : normalizedGroupName.includes('KUAH')
          ? 'BROTH'
          : normalizedGroupName.includes('ISIAN')
            ? 'FILLING'
            : 'NONE';
      const requiredForSelfOrder = source === 'SELF_ORDER' && (selfOrderRole === 'BROTH' || selfOrderRole === 'FILLING');
      if (source === 'SELF_ORDER' && condimentsEnabled && applicable && (group.required || Number(group.min_select || 0) > 0 || requiredForSelfOrder) && availableOptionCount.get(group.id) && !selectedGroupIds.has(group.id)) {
        return fail(400, `${group.name} wajib dipilih untuk ${menu.name}`);
      }
    }
    const unitPrice = isManual && actor ? Math.max(0, Math.floor(Number(item.price) || 0)) : Number(menu.price || 0) + extras;
    normalizedItems.push({
      menu_item_id: menu.id,
      item_name: isManual ? String(item.menuName || 'Lainnya').trim().slice(0, 100) : menu.name,
      quantity,
      unit_price: unitPrice,
      total_price: unitPrice * quantity,
      modifiers,
      notes: item.notes ? String(item.notes).slice(0, 500) : null,
      kitchen_status: 'PENDING',
      category: menu.category,
    });
  }

  for (const [rawMaterialId, required] of requiredRawStock) {
    const available = rawStock.get(rawMaterialId);
    const reservedRaw = unpaidReservation.reservedByRawId.get(rawMaterialId) || 0;
    const effectiveRawAvailable = Math.max(0, (available?.quantity || 0) - reservedRaw);
    if ((!available || effectiveRawAvailable < required) && required > (previousRawStock.get(rawMaterialId) || 0)) {
      return fail(409, `Stok ${available?.name || 'bahan baku'} tidak mencukupi untuk pesanan ini (sebagian sedang terpesan pada tagihan aktif)`);
    }
  }

  const subtotal = normalizedItems.reduce((sum, item) => sum + item.total_price, 0);
  // Self-order tidak boleh menetapkan diskon: halaman QR tidak terautentikasi, dan klien
  // sahnya selalu mengirim 0 (SelfOrderLandingPage.tsx). Tanpa ini, penelepon anonim bisa
  // mengirim discount = subtotal sehingga tiket masuk dapur dengan tagihan nol.
  const discount = source === 'SELF_ORDER'
    ? 0
    : Math.max(0, Math.min(subtotal, Math.floor(Number(input.discount) || 0)));
  const requestedDiscountType = String(input.discountType || '').toUpperCase();
  const discountType = discount <= 0
    ? 'NONE'
    : DISCOUNT_TYPES.has(requestedDiscountType) && requestedDiscountType !== 'NONE'
      ? requestedDiscountType
      : 'PROMO';
  // Sama alasannya dengan diskon; tidak ada konfigurasi pajak sisi server, dan klien
  // self-order sah memang selalu mengirim 0.
  // PENTING saat fitur pajak diaktifkan: baris di bawah memaksa pajak nol KHUSUS
  // self-order. Hari ini benar (pajak sudah termasuk harga menu, klien self-order
  // mengirim 0, dan tidak ada konfigurasi pajak sisi server). Tapi begitu pajak
  // dihitung terpisah, ini membuat pesanan QR tidak kena pajak sementara pesanan
  // kasir kena — selisih yang baru ketahuan saat tutup buku.
  // Yang benar saat itu: server MENGHITUNG SENDIRI pajak dari konfigurasi outlet
  // untuk SEMUA sumber, dan berhenti mempercayai input.tax dari klien mana pun
  // (termasuk kasir, yang juga tidak terverifikasi hari ini).
  const tax = source === 'SELF_ORDER' ? 0 : Math.max(0, Math.floor(Number(input.tax) || 0));
  const merchantChannel = source === 'POS'
    ? normalizeMerchantChannel(input.merchantChannel || input.paymentMethod)
    : undefined;
  const merchantOrderCode = merchantChannel && input.merchantOrderCode
    ? String(input.merchantOrderCode).trim().slice(0, 60)
    : undefined;
  const baseTotal = Math.max(0, subtotal - discount + tax);
  const requestedMerchantGross = merchantChannel ? Math.floor(Number(input.merchantGrossTotal) || 0) : 0;
  const total = merchantChannel && requestedMerchantGross > 0 ? requestedMerchantGross : baseTotal;
  const orderNumber = `${source === 'SELF_ORDER' ? 'SO' : 'POS'}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  // Kunci idempotensi. Utamakan clientRequestId dari terminal: kasir mengirim
  // UUID yang STABIL untuk satu bill, sehingga percobaan ulang setelah jaringan
  // putus mendarat di baris yang sama (checkout_order memakai ulang baris untuk
  // tenant_id + client_request_id yang sama) alih-alih membuat order kedua.
  // input.id hanya berupa UUID pada order yang SUDAH tersimpan; untuk order baru
  // isinya id draf lokal, sehingga tanpa clientRequestId server terpaksa membuat
  // UUID acak baru pada setiap request dan pengaman duplikat tidak pernah aktif.
  const clientRequestId = requestKey || crypto.randomUUID();

  // Self-order tidak pernah boleh menyatakan dirinya sudah dibayar. Tanpa
  // payment gateway, hanya terminal staff terautentikasi yang mengubah PAID.
  const paymentStatus = source === 'SELF_ORDER'
    ? 'UNPAID'
    : input.paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';
  const rawPaymentMethod = String(input.paymentMethod || '').trim().toUpperCase();
  const dbPaymentMethod = merchantChannel
    ? 'TRANSFER'
    : (PAYMENT_METHODS.has(rawPaymentMethod) ? rawPaymentMethod : null);
  const rawCashPaid = Math.floor(Number(input.cashPaid));
  const cashPaid = merchantChannel
    ? (paymentStatus === 'PAID' ? total : null)
    : (Number.isFinite(rawCashPaid) && rawCashPaid > 0 ? rawCashPaid : null);
  // Kembalian dihitung ulang di server; angka dari browser tidak dipercaya.
  const change = !merchantChannel && cashPaid !== null && cashPaid >= total ? cashPaid - total : 0;

  // Tagihan pisahan menunggu di meja yang masih dipegang tagihan asalnya. Nomor
  // mejanya tetap tampil, tetapi mejanya tidak direbut saat bill disimpan ulang.
  const staysOnSplitTable = Boolean(splitTableId) && !merchantChannel && table?.id === splitTableId;
  const effectiveTable = merchantChannel || staysOnSplitTable ? null : table;
  const tableNumStr = !merchantChannel && input.tableNumber && input.tableNumber !== '-' ? String(input.tableNumber).trim() : null;

  const orderPayload = {
    order_id: existingOrderId || null,
    tenant_id: branch.tenant_id,
    branch_id: branchId,
    table_id: effectiveTable?.id || null,
    table_number: tableNumStr,
    cashier_user_id: actor?.id || null,
    client_request_id: clientRequestId,
    order_number: orderNumber,
    source,
    // Order online merchant selalu TAKE_AWAY agar stok kemasan & resep terpotong otomatis.
    order_type: merchantChannel || input.type === 'TAKE_AWAY' ? 'TAKE_AWAY' : 'DINE_IN',
    status: resolveSavedOrderStatus(input.status, paymentStatus, existingStatus),
    payment_status: paymentStatus,
    customer_name: String(input.customerName || (merchantChannel ? ONLINE_MERCHANT_CHANNELS.has(merchantChannel) && merchantChannel : 'Guest') || 'Guest').trim().slice(0, 100),
    subtotal_amount: subtotal,
    discount_amount: discount,
    tax_amount: tax,
    total_amount: total,
    notes: JSON.stringify({
      cashierName: actor?.name || 'Self Order',
      shiftId: input.shiftId || selfOrderShiftId || '',
      paymentMethod: merchantChannel || dbPaymentMethod,
      merchantChannel,
      merchantOrderCode,
      merchantGrossTotal: merchantChannel && requestedMerchantGross > 0 ? requestedMerchantGross : undefined,
      cashPaid,
      change,
      tableNumber: tableNumStr,
      customerNotes: input.notes ? String(input.notes).trim().slice(0, 500) : undefined,
      discountType,
      condimentsEnabled,
    }),
    payment_method: dbPaymentMethod,
    paid_amount: cashPaid,
    change_amount: change,
    shift_id: input.shiftId ? String(input.shiftId).slice(0, 100) : (selfOrderShiftId || null),
    cashier_name: actor?.name || 'Self Order',
    // Item yang dilihat kasir saat membuka bill; RPC menolak bila sudah berubah.
    ...(source === 'POS' && existingOrderId && Array.isArray(input.expectedItemIds)
      ? { expected_item_ids: input.expectedItemIds.map(String).slice(0, 200) }
      : {}),
  };

  // Kunci idempotensi ditetapkan RPC dari order_id, supaya bill yang diedit
  // lalu dibayar ulang tetap menghasilkan satu baris payments.
  const paymentPayload = paymentStatus === 'PAID' && total > 0
    ? {
        method: dbPaymentMethod || 'CASH',
        amount: total,
        paid_amount: cashPaid,
        processed_by: actor?.id || null,
      }
    : null;

  // Self-order memakai RPC khusus yang mengunci row meja sebelum membuat order,
  // atau append_self_order_items ketika perangkat pemesan pertama menambah item.
  const checkoutItems = normalizedItems.map(({ category: _category, ...item }) => item);
  const appendTokenHash = appendToOrderId ? await hashSelfOrderSessionToken(rawTableSessionToken) : '';
  const { data: checkout, error: checkoutError } = source === 'SELF_ORDER'
    ? (appendToOrderId
      ? await admin.rpc('append_self_order_items', {
        p_order: {
          order_id: appendToOrderId,
          tenant_id: branch.tenant_id,
          branch_id: branchId,
          table_id: table.id,
          table_session_token_hash: appendTokenHash,
          ...(requestKey ? { client_request_id: requestKey } : {}),
          added_subtotal_amount: subtotal,
          added_tax_amount: tax,
          added_total_amount: total,
          appended_customer_notes: input.notes ? String(input.notes).trim().slice(0, 240) : null,
        },
        p_items: checkoutItems,
      })
      : await admin.rpc('checkout_self_order', {
        p_order: {
          ...orderPayload,
          ...(newSelfOrderSessionTokenHash ? { table_session_token_hash: newSelfOrderSessionTokenHash } : {}),
        },
        p_items: checkoutItems,
      }))
    : await admin.rpc('checkout_order', {
      p_order: orderPayload,
      p_items: checkoutItems,
      p_payment: paymentPayload,
    });
  const savedOrderId = (checkout as any)?.order_id;
  if (checkoutError || !savedOrderId) {
    const errMsg = checkoutError?.message || '';
    if (source === 'SELF_ORDER' && errMsg.includes('SELF_ORDER_TABLE_UNAVAILABLE')) {
      return fail(409, `Meja ${input.tableNumber || ''} baru saja digunakan pelanggan lain. Minta nomor meja lain kepada kasir.`);
    }
    if (source === 'SELF_ORDER' && errMsg.includes('SELF_ORDER_SESSION_INVALID')) {
      return fail(409, `Sesi tambah pesanan Meja ${input.tableNumber || ''} sudah tidak berlaku. Silakan tambah pesanan melalui kasir.`);
    }
    if (source === 'SELF_ORDER' && errMsg.includes('SELF_ORDER_ALREADY_CLOSED')) {
      return fail(409, 'Tagihan meja ini sudah lunas atau ditutup. Silakan buat pesanan baru.');
    }
    if (errMsg.includes('ORDER_CHANGED')) {
      return fail(409, 'Isi pesanan baru saja berubah. Periksa tambahannya lalu coba lagi.');
    }
    if (errMsg.includes('ORDER_LOCKED')) {
      return fail(409, 'Pesanan ini sudah lunas atau dibatalkan dari perangkat lain.');
    }
    if (errMsg.includes('INSUFFICIENT_RESERVED_STOCK:')) {
      const materialOrMenu = errMsg.split('INSUFFICIENT_RESERVED_STOCK:')[1]?.split('\n')[0]?.trim() || 'menu';
      return fail(409, `Stok ${materialOrMenu} baru saja habis dipesan meja lain.`);
    }
    return fail(500, 'Pesanan gagal disimpan');
  }

  // Pindah meja: jangan lagi menunggu giliran memegang meja lama.
  if (splitTableId && !staysOnSplitTable) {
    const { error: detachError } = await admin.from('orders').update({ split_table_id: null }).eq('id', savedOrderId).eq('branch_id', branchId);
    if (detachError) return fail(500, 'Pesanan tersimpan, tetapi status meja belum tersinkron. Muat ulang lalu coba lagi.');
  }

  if (effectiveTable?.id && source !== 'SELF_ORDER') {
    const tableUpdate = await syncTableForOrder(
      admin,
      branchId,
      effectiveTable.id,
      savedOrderId,
      isBillSettled(orderPayload.status, paymentStatus),
    );
    if (tableUpdate.error) {
      return fail(500, 'Pesanan tersimpan, tetapi status meja belum tersinkron. Muat ulang lalu coba lagi.');
    }
  }

  const [{ data: savedRow }, { data: savedItems, error: savedItemsError }] = await Promise.all([
    admin.from('orders').select(ORDER_READ_FIELDS).eq('id', savedOrderId).single(),
    admin.from('order_items').select(ORDER_ITEM_READ_FIELDS).eq('order_id', savedOrderId).order('created_at'),
  ]);
  if (!savedRow || savedItemsError) return fail(500, 'Pesanan gagal dibaca setelah disimpan');

  const hydratedItems = (savedItems || []).map((item) => ({
    ...item,
    category: (menuMap.get(item.menu_item_id) as any)?.category || 'MAKANAN',
  }));

  const mappedResult = mapOrder(savedRow, hydratedItems);
  const shouldExposeSessionToken = Boolean(
    source === 'SELF_ORDER'
    && !appendToOrderId
    && newSelfOrderSessionToken
    && (checkout as any)?.created,
  );
  return {
    status: (checkout as any)?.created ? 201 : 200,
    data: shouldExposeSessionToken
      ? { ...mappedResult, selfOrderSessionToken: newSelfOrderSessionToken }
      : mappedResult,
  };
}
