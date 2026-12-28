import type { SupabaseClient } from '@supabase/supabase-js';
import { SHIFT_SYSTEM_NOTE_MARKER } from '../utils/shiftIssues';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVE_STATUSES = ['OPEN', 'HANDOVER'];
// KITCHEN boleh BACA status shift (KDS butuh konteks shift), tetapi tidak boleh
// membuka/menutup shift — mutasi shift dijaga terpisah di bawah.
const ALLOWED_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR', 'KITCHEN']);
const SHIFT_MUTATION_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR']);

type ShiftMerchantCode = 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD';

const resolveShiftSaleMerchant = (method?: unknown, notes?: unknown): ShiftMerchantCode | null => {
  const normalize = (val: unknown): ShiftMerchantCode | null => {
    const upper = String(val || '').trim().toUpperCase();
    if (upper === 'GRAB' || upper === 'GRABFOOD') return 'GRABFOOD';
    if (upper === 'SHOPEE' || upper === 'SHOPEEFOOD') return 'SHOPEEFOOD';
    if (upper === 'GOJEK' || upper === 'GOFOOD') return 'GOFOOD';
    return null;
  };
  const byMethod = normalize(method);
  if (byMethod) return byMethod;
  if (typeof notes === 'string' && notes.startsWith('{')) {
    try {
      const meta = JSON.parse(notes);
      return normalize(meta?.merchantChannel || meta?.paymentMethod);
    } catch {
      return null;
    }
  }
  return null;
};

export interface ShiftRequestResult {
  status: number;
  data: unknown;
}

const fail = (status: number, error: string): ShiftRequestResult => ({ status, data: { error } });

async function getActor(accessToken: string, branchId: string, admin: SupabaseClient, cacheTtlMs: number) {
  const actor = await resolveBranchActor(admin, accessToken, branchId, cacheTtlMs);
  if (!actor) return null;
  const role = actor.role || 'KASIR';
  if (!ALLOWED_ROLES.has(role)) return null;
  return {
    userId: actor.userId,
    tenantId: actor.tenantId,
    name: actor.displayName || 'Kasir',
    role,
  };
}

async function readActiveShift(branchId: string, admin: SupabaseClient) {
  const { data, error } = await admin
    .from('cashier_shifts')
    .select('*')
    .eq('branch_id', branchId)
    .in('status', ACTIVE_STATUSES)
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function aggregateShiftMetrics(shiftId: string, branchId: string, admin: SupabaseClient) {
  const [paymentResult, cashResult] = await Promise.all([
    admin.from('payments')
      .select('amount,method,orders!inner(status,notes)')
      .eq('branch_id', branchId)
      .eq('shift_id', shiftId)
      .eq('status', 'PAID')
      .neq('orders.status', 'CANCELLED'),
    admin
      .from('expense_income_records')
      .select('record_type,amount')
      .eq('branch_id', branchId)
      .eq('shift_id', shiftId),
  ]);
  if (cashResult.error) throw cashResult.error;

  let sales = (paymentResult.data || []).map((payment: any) => {
    const ord = Array.isArray(payment.orders) ? payment.orders[0] : payment.orders;
    return {
      amount: Number(payment.amount || 0),
      method: payment.method,
      notes: ord?.notes,
    };
  });
  if (paymentResult.error) {
    // Fallback sampai migrasi paid_shift_id/payment.shift_id diterapkan.
    const { data: orders, error } = await admin.from('orders')
      .select('total_amount,payment_method,notes')
      .eq('branch_id', branchId)
      .eq('shift_id', shiftId)
      .eq('payment_status', 'PAID')
      .neq('status', 'CANCELLED');
    if (error) throw error;
    sales = (orders || []).map((order: any) => ({
      amount: Number(order.total_amount || 0),
      method: order.payment_method,
      notes: order.notes,
    }));
  }

  let grossOmset = 0;
  let posOmset = 0;
  let cashSales = 0;
  let nonCashSales = 0;
  let merchantOmset = 0;
  const merchantBreakdown: Record<ShiftMerchantCode, number> = {
    GRABFOOD: 0,
    SHOPEEFOOD: 0,
    GOFOOD: 0,
  };
  for (const sale of sales) {
    const amount = sale.amount;
    grossOmset += amount;
    const merchant = resolveShiftSaleMerchant(sale.method, sale.notes);
    if (merchant) {
      merchantOmset += amount;
      merchantBreakdown[merchant] += amount;
    } else {
      posOmset += amount;
      if (sale.method === 'CASH' || !sale.method) cashSales += amount;
      else nonCashSales += amount;
    }
  }

  let totalExpense = 0;
  let totalIncome = 0;
  for (const record of cashResult.data || []) {
    const amount = Number(record.amount || 0);
    if (record.record_type === 'EXPENSE') totalExpense += amount;
    else if (record.record_type === 'INCOME') totalIncome += amount;
  }

  return { grossOmset, posOmset, cashSales, nonCashSales, merchantOmset, merchantBreakdown, totalExpense, totalIncome };
}

/**
 * Memetakan BANYAK shift sekaligus dengan jumlah query tetap (4), bukan ~4 query
 * PER shift. Riwayat shift memuat sampai 100 baris; versi lama menjalankan
 * ~400 query dalam satu permintaan — beban DB & egress yang besar.
 */
async function mapShiftsBatch(rows: any[], branchId: string, admin: SupabaseClient) {
  if (rows.length === 0) return [];
  const shiftIds = rows.map((row) => row.id);
  // Ikutkan PENUTUP shift, bukan hanya pembukanya. Tanpa ini laporan selalu
  // menampilkan nama pembuka walau shift ditutup orang lain, sehingga terlihat
  // seolah sesi pembuka masih menyangkut di shift berjalan.
  const userIds = [...new Set(rows.flatMap((row) => [row.opened_by, row.closed_by]).filter(Boolean))];

  // Server data membatasi 1.000 baris per permintaan, sedangkan 100 shift bisa
  // memuat ribuan pembayaran. Ambil per kelompok shift, tiap kelompok sampai habis.
  const readAllByShift = async (build: (ids: string[]) => any): Promise<{ data: any[]; error: any }> => {
    const groups: string[][] = [];
    for (let i = 0; i < shiftIds.length; i += 10) groups.push(shiftIds.slice(i, i + 10));
    const parts = await Promise.all(groups.map(async (ids) => {
      const found: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await build(ids).order('id').range(from, from + 999);
        if (error) return { data: [] as any[], error };
        found.push(...(data || []));
        if ((data || []).length < 1000) return { data: found, error: null };
      }
    }));
    const failed = parts.find((part) => part.error);
    return failed ? { data: [], error: failed.error } : { data: parts.flatMap((part) => part.data), error: null };
  };

  const [profilesRes, membersRes, paymentsRes, expensesRes] = await Promise.all([
    userIds.length
      ? admin.from('user_profiles').select('user_id,display_name').in('user_id', userIds)
      : Promise.resolve({ data: [], error: null }),
    userIds.length
      ? admin.from('branch_members').select('user_id,role').eq('branch_id', branchId).in('user_id', userIds)
      : Promise.resolve({ data: [], error: null }),
    readAllByShift((ids) => admin.from('payments')
      .select('id,shift_id,amount,method,orders!inner(status,notes)')
      .eq('branch_id', branchId)
      .in('shift_id', ids)
      .eq('status', 'PAID')
      .neq('orders.status', 'CANCELLED')),
    readAllByShift((ids) => admin.from('expense_income_records')
      .select('id,shift_id,record_type,amount')
      .eq('branch_id', branchId)
      .in('shift_id', ids)),
  ]);
  if (expensesRes.error) throw expensesRes.error;

  const names = new Map((profilesRes.data || []).map((r: any) => [r.user_id, r.display_name]));
  const roles = new Map((membersRes.data || []).map((r: any) => [r.user_id, r.role]));

  // Fallback bila kolom payments.shift_id belum ada (migrasi lama).
  let salesRows: Array<{ shift_id: string; amount: number; method: string; notes?: string }> = [];
  if (paymentsRes.error) {
    const { data: orders, error: ordersError } = await admin.from('orders')
      .select('shift_id,total_amount,payment_method,notes')
      .eq('branch_id', branchId)
      .in('shift_id', shiftIds)
      .eq('payment_status', 'PAID')
      .neq('status', 'CANCELLED');
    if (ordersError) throw ordersError;
    salesRows = (orders || []).map((o: any) => ({
      shift_id: o.shift_id,
      amount: Number(o.total_amount || 0),
      method: o.payment_method,
      notes: o.notes,
    }));
  } else {
    salesRows = (paymentsRes.data || []).map((p: any) => {
      const ord = Array.isArray(p.orders) ? p.orders[0] : p.orders;
      return {
        shift_id: p.shift_id,
        amount: Number(p.amount || 0),
        method: p.method,
        notes: ord?.notes,
      };
    });
  }

  type ShiftMetricBucket = {
    grossOmset: number;
    posOmset: number;
    cashSales: number;
    nonCashSales: number;
    merchantOmset: number;
    merchantBreakdown: Record<ShiftMerchantCode, number>;
    totalExpense: number;
    totalIncome: number;
  };
  const emptyBucket = (): ShiftMetricBucket => ({
    grossOmset: 0,
    posOmset: 0,
    cashSales: 0,
    nonCashSales: 0,
    merchantOmset: 0,
    merchantBreakdown: { GRABFOOD: 0, SHOPEEFOOD: 0, GOFOOD: 0 },
    totalExpense: 0,
    totalIncome: 0,
  });
  const metrics = new Map<string, ShiftMetricBucket>();
  const bucket = (id: string) => {
    let m = metrics.get(id);
    if (!m) { m = emptyBucket(); metrics.set(id, m); }
    return m;
  };
  salesRows.forEach((s) => {
    if (!s.shift_id) return;
    const m = bucket(s.shift_id);
    m.grossOmset += s.amount;
    const merchant = resolveShiftSaleMerchant(s.method, s.notes);
    if (merchant) {
      m.merchantOmset += s.amount;
      m.merchantBreakdown[merchant] += s.amount;
    } else {
      m.posOmset += s.amount;
      if (s.method === 'CASH' || !s.method) m.cashSales += s.amount;
      else m.nonCashSales += s.amount;
    }
  });
  (expensesRes.data || []).forEach((r: any) => {
    if (!r.shift_id) return;
    const m = bucket(r.shift_id);
    const amount = Number(r.amount || 0);
    if (r.record_type === 'EXPENSE') m.totalExpense += amount;
    else if (r.record_type === 'INCOME') m.totalIncome += amount;
  });

  return rows.map((row) => ({
    id: row.id,
    staffId: row.opened_by || '',
    staffName: names.get(row.opened_by) || 'Kasir',
    staffRole: roles.get(row.opened_by) || 'KASIR',
    closedById: row.closed_by || undefined,
    closedByName: row.closed_by ? (names.get(row.closed_by) || 'Kasir') : undefined,
    closedByRole: row.closed_by ? (roles.get(row.closed_by) || 'KASIR') : undefined,
    startTime: row.opened_at,
    endTime: row.closed_at || undefined,
    initialCash: Number(row.opening_cash || 0),
    ...(metrics.get(row.id) || emptyBucket()),
    status: row.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
    notes: row.variance_reason || undefined,
    actualCash: row.actual_cash == null ? undefined : Number(row.actual_cash),
    expectedCash: row.expected_cash == null ? undefined : Number(row.expected_cash),
    varianceAmount: row.variance_amount == null ? undefined : Number(row.variance_amount),
    branchId: row.branch_id,
  }));
}

async function mapShift(row: any, admin: SupabaseClient) {
  const [{ data: staffProfile }, { data: staffMembership }, { data: closerProfile }, { data: closerMembership }, metrics] = await Promise.all([
    row.opened_by
      ? admin.from('user_profiles').select('display_name').eq('user_id', row.opened_by).maybeSingle()
      : Promise.resolve({ data: null }),
    row.opened_by
      ? admin.from('branch_members').select('role').eq('user_id', row.opened_by).eq('branch_id', row.branch_id).maybeSingle()
      : Promise.resolve({ data: null }),
    row.closed_by
      ? admin.from('user_profiles').select('display_name').eq('user_id', row.closed_by).maybeSingle()
      : Promise.resolve({ data: null }),
    row.closed_by
      ? admin.from('branch_members').select('role').eq('user_id', row.closed_by).eq('branch_id', row.branch_id).maybeSingle()
      : Promise.resolve({ data: null }),
    aggregateShiftMetrics(row.id, row.branch_id, admin),
  ]);

  return {
    id: row.id,
    staffId: row.opened_by || '',
    staffName: staffProfile?.display_name || 'Kasir',
    staffRole: staffMembership?.role || 'KASIR',
    closedById: row.closed_by || undefined,
    closedByName: row.closed_by ? (closerProfile?.display_name || 'Kasir') : undefined,
    closedByRole: row.closed_by ? (closerMembership?.role || 'KASIR') : undefined,
    startTime: row.opened_at,
    endTime: row.closed_at || undefined,
    initialCash: Number(row.opening_cash || 0),
    ...metrics,
    status: row.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
    notes: row.variance_reason || undefined,
    actualCash: row.actual_cash == null ? undefined : Number(row.actual_cash),
    expectedCash: row.expected_cash == null ? undefined : Number(row.expected_cash),
    varianceAmount: row.variance_amount == null ? undefined : Number(row.variance_amount),
    branchId: row.branch_id,
  };
}

export async function handleShiftRequest(
  method: string,
  payload: any,
  accessToken: string,
  admin: SupabaseClient,
): Promise<ShiftRequestResult> {
  if (method !== 'GET' && method !== 'POST') return fail(405, 'Method not allowed');
  const branchId = String(payload.branchId || payload.branch_id || '');
  if (!UUID_PATTERN.test(branchId)) return fail(400, 'Outlet tidak valid');

  let actor;
  try {
    actor = await getActor(
      accessToken,
      branchId,
      admin,
      method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
    );
  } catch (error) {
    console.error('Error validating shift actor:', error);
    return fail(500, 'Gagal memverifikasi sesi shift');
  }
  if (!actor) return fail(401, 'Sesi telah berakhir. Silakan masuk kembali.');

  const { data: branch, error: branchError } = await admin
    .from('branches')
    .select('tenant_id,is_active')
    .eq('id', branchId)
    .maybeSingle();
  if (branchError) return fail(500, 'Gagal memeriksa outlet');
  if (!branch?.is_active || branch.tenant_id !== actor.tenantId) return fail(403, 'Outlet tidak aktif atau tidak dapat diakses');

  if (method === 'GET') {
    try {
      if (String(payload.history || '').toLowerCase() === 'true') {
        let historyQuery = admin
          .from('cashier_shifts')
          .select('*')
          .eq('branch_id', branchId)
          .eq('status', 'CLOSED')
          .order('closed_at', { ascending: false })
          .limit(100);
        const from = typeof payload.from === 'string' ? payload.from : '';
        const to = typeof payload.to === 'string' ? payload.to : '';
        // Riwayat shift memuat omzet, selisih kas, dan setoran seluruh outlet.
        // Peran non-manajemen hanya boleh melihat shift yang IA sendiri buka atau
        // tutup; tanpa penyaring ini kasir melihat omzet semua shift, termasuk
        // milik owner, beserta totalnya.
        const MANAGEMENT_ROLES = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'];
        if (!MANAGEMENT_ROLES.includes(actor.role)) {
          historyQuery = historyQuery.or(`opened_by.eq.${actor.userId},closed_by.eq.${actor.userId}`);
        }
        if (from) historyQuery = historyQuery.gte('opened_at', from);
        if (to) historyQuery = historyQuery.lt('opened_at', to);
        const { data: rows, error } = await historyQuery;
        if (error) throw error;
        // Batch: 4 query total, bukan ~4 query per shift (100 shift = ~400 query).
        return { status: 200, data: { shifts: await mapShiftsBatch(rows || [], branchId, admin) } };
      }
      const active = await readActiveShift(branchId, admin);
      return { status: 200, data: { shift: active ? await mapShift(active, admin) : null } };
    } catch (error) {
      console.error('Error fetching cashier shift:', error);
      return fail(500, 'Gagal membaca data shift dari server');
    }
  }

  // Mutasi shift (buka/tutup/HANDOVER/biaya) tetap khusus kasir & manajemen.
  if (!SHIFT_MUTATION_ROLES.has(actor.role)) return fail(403, 'Peran ini tidak dapat mengubah shift');

  const action = String(payload.action || '').toUpperCase();

  if (action === 'OPEN') {
    try {
      const existing = await readActiveShift(branchId, admin);
      if (existing) {
        return { status: 200, data: { shift: await mapShift(existing, admin), alreadyOpen: true } };
      }

      const initialCash = Math.floor(Number(payload.initialCash ?? payload.openingCash ?? 0));
      if (!Number.isFinite(initialCash) || initialCash < 0) return fail(400, 'Modal awal tidak valid');

      const { data: inserted, error: insertError } = await admin
        .from('cashier_shifts')
        .insert({
          tenant_id: branch.tenant_id,
          branch_id: branchId,
          opening_cash: initialCash,
          status: 'OPEN',
          opened_by: actor.userId,
          opened_at: new Date().toISOString(),
        })
        .select('*')
        .single();

      if (insertError) {
        // Indeks unik per outlet menjadi pagar terakhir bila dua perangkat
        // menekan Buka Shift pada waktu yang hampir bersamaan.
        if (insertError.code === '23505') {
          const concurrentShift = await readActiveShift(branchId, admin);
          if (concurrentShift) {
            return { status: 200, data: { shift: await mapShift(concurrentShift, admin), alreadyOpen: true } };
          }
        }
        throw insertError;
      }

      return { status: 200, data: { shift: await mapShift(inserted, admin), alreadyOpen: false } };
    } catch (error) {
      console.error('Error opening cashier shift:', error);
      return fail(500, 'Gagal membuka shift di server');
    }
  }

  if (action === 'CLOSE') {
    const requestedShiftId = String(payload.shiftId || '');
    if (requestedShiftId && !UUID_PATTERN.test(requestedShiftId)) return fail(400, 'ID shift tidak valid');

    try {
      let target = requestedShiftId
        ? (await admin.from('cashier_shifts').select('*').eq('id', requestedShiftId).eq('branch_id', branchId).maybeSingle())
        : { data: await readActiveShift(branchId, admin), error: null };

      if (target.error) throw target.error;
      if (!target.data) return fail(404, 'Shift tidak ditemukan pada outlet ini');

      if (target.data.status === 'CLOSED') {
        const active = await readActiveShift(branchId, admin);
        if (active && active.id !== target.data.id) {
          return fail(409, 'Shift aktif sudah berubah. Muat ulang status sebelum menutup shift.');
        }
        return {
          status: 200,
          data: { success: true, closedShiftId: target.data.id, closedAt: target.data.closed_at || null },
        };
      }

      const closedAt = new Date().toISOString();
      const updateData: Record<string, unknown> = {
        status: 'CLOSED',
        closed_at: closedAt,
        closed_by: actor.userId,
        // Skema cashier_shifts menyimpan catatan penutupan pada variance_reason.
        variance_reason: String(payload.notes || payload.closingNotes || '').slice(0, 1000),
      };
      // Kas yang DIHARAPKAN dan SELISIH dihitung di server, tidak lagi diterima
      // dari klien. Sebelumnya ketiganya disimpan apa adanya dari payload,
      // sehingga angka selisih -- satu-satunya hal yang ingin dihasilkan oleh
      // penutupan shift -- dipasok oleh orang yang sedang diaudit. Kasir yang
      // mengambil uang laci bisa mengirim expectedCash sama dengan sisa fisik
      // dan selisih nol, lalu setiap tampilan berikutnya mengulang angka itu
      // (klien lebih memilih nilai tersimpan: shift.expectedCash ?? hitung).
      //
      // aggregateShiftMetrics sudah menghitung semua masukan rumus ini dari
      // payments / expense_income_records / orders, dan sudah dipakai saat
      // membaca riwayat shift. Penutupan shift hanya belum memanggilnya.
      // Shift TIDAK BOLEH menggantung: penutupan tidak pernah diblokir oleh
      // hitungan. Angka ganjil (negatif, gagal agregasi) tetap disimpan dan
      // ditandai, lalu muncul sebagai selisih +/- di Z-Report & notice shift.
      const openingCash = Math.floor(Number(target.data.opening_cash || 0));
      const systemNotes: string[] = [];
      let expectedCash: number;
      try {
        const metrics = await aggregateShiftMetrics(target.data.id, branchId, admin);
        expectedCash = openingCash + metrics.cashSales + metrics.totalIncome - metrics.totalExpense;
      } catch (metricsError) {
        console.error('Shift close: agregasi gagal, memakai hitungan kasir:', metricsError);
        const clientExpected = Number(payload.expectedCash);
        expectedCash = Number.isFinite(clientExpected) ? Math.floor(clientExpected) : openingCash;
        systemNotes.push(`${SHIFT_SYSTEM_NOTE_MARKER} Hitung server gagal; kas diharapkan memakai angka kasir.`);
      }
      const clientExpected = Number(payload.expectedCash);
      if (Number.isFinite(clientExpected) && Math.abs(Math.floor(clientExpected) - expectedCash) >= 1000) {
        systemNotes.push(`${SHIFT_SYSTEM_NOTE_MARKER} Hitungan kasir Rp ${Math.floor(clientExpected).toLocaleString('id-ID')} berbeda dari server Rp ${expectedCash.toLocaleString('id-ID')}.`);
      }
      updateData.expected_cash = expectedCash;

      // actualCash tetap SAH datang dari klien: itu uang fisik yang dihitung
      // kasir, dan server tidak punya cara mengetahuinya. Yang tidak sah adalah
      // menerima angka TURUNAN. Bila hitungan fisik tidak dikirim, selisih
      // dibiarkan kosong -- lebih jujur daripada memalsukan nol.
      const rawActual = Number(payload.actualCash);
      if (payload.actualCash !== undefined && Number.isFinite(rawActual) && rawActual >= 0) {
        const actualCash = Math.floor(rawActual);
        updateData.actual_cash = actualCash;
        updateData.variance_amount = actualCash - expectedCash;
      }

      if (systemNotes.length) {
        updateData.variance_reason = [updateData.variance_reason, ...systemNotes].filter(Boolean).join(' ').slice(0, 1000);
      }
      const runClose = (data: Record<string, unknown>) => admin
        .from('cashier_shifts')
        .update(data)
        .eq('id', target.data.id)
        .eq('branch_id', branchId)
        .in('status', ACTIVE_STATUSES)
        .select('id,closed_at')
        .maybeSingle();

      let { data: closed, error: updateError } = await runClose(updateData);
      if (updateError && String(updateError.code) === '23514') {
        // Batasan CHECK lama (mis. expected_cash >= 0 sebelum migrasi 063):
        // tetap tutup shift, simpan angka di catatan agar tidak hilang.
        console.error('Shift close: CHECK gagal, menutup dengan mode darurat:', updateError);
        const fallback: Record<string, unknown> = {
          status: 'CLOSED',
          closed_at: closedAt,
          closed_by: actor.userId,
          actual_cash: updateData.actual_cash ?? null,
          variance_reason: [
            updateData.variance_reason,
            `${SHIFT_SYSTEM_NOTE_MARKER} Ditutup darurat: kas diharapkan Rp ${expectedCash.toLocaleString('id-ID')}, selisih Rp ${Number(updateData.variance_amount ?? 0).toLocaleString('id-ID')}.`,
          ].filter(Boolean).join(' ').slice(0, 1000),
        };
        ({ data: closed, error: updateError } = await runClose(fallback));
      }

      if (updateError) throw updateError;
      if (!closed) return fail(409, 'Status shift telah berubah di perangkat lain. Silakan sinkronkan ulang.');

      return {
        status: 200,
        data: {
          success: true,
          closedShiftId: closed.id,
          closedAt: closed.closed_at || closedAt,
          // Angka hasil hitungan SERVER, supaya layar penutupan & struk Z-Report
          // menampilkan yang benar-benar tersimpan, bukan hitungan lokal.
          expectedCash,
          actualCash: updateData.actual_cash ?? null,
          varianceAmount: updateData.variance_amount ?? null,
        },
      };
    } catch (error) {
      console.error('Error closing cashier shift:', error);
      return fail(500, 'Gagal menutup shift di server');
    }
  }

  return fail(400, 'Aksi shift tidak dikenal');
}
