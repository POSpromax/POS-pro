import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { handleOrderRequest } from '../src/server/orderManagement';
import { handleMenuAvailabilityRequest } from '../src/server/menuAvailability';
import { getPublicCatalog } from '../src/server/publicCatalog';
import { parsePaymentPortions } from '../src/shared/paymentPortions';
import { buildJointReceipt, previewSplit, splitEvenly, tenderProblem } from '../src/utils/billSettlement';
import { formatOrderPayment, paidByMethod, paidNonCash } from '../src/utils/merchantChannel';
import { keepMenuMasterStock } from '../src/utils/menuStock';
import { BluetoothPrinterService } from '../src/services/bluetoothPrinter';
import type { MenuItem, Order } from '../src/types/pos';

// Transport tiruan: tidak pernah menyentuh Supabase sungguhan.
const BRANCH = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const ORDER = '55555555-5555-4555-8555-555555555555';
const OTHER = '56555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const MENU = '67666666-6666-4666-8666-666666666666';
const SHIFT = '77777777-7777-4777-8777-777777777777';
const REQUEST = '88888888-8888-4888-8888-888888888888';
const TABLE = '99999999-9999-4999-8999-999999999999';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

let serial = 0;
const fixture = (tables: Record<string, any>, rpc?: (name: string, body: any) => unknown, role = 'KASIR') => {
  const rpcs: Array<{ name: string; body: any }> = [];
  const writes: Array<{ table: string; url: URL; body: any }> = [];
  const all: Record<string, any> = {
    user_profiles: { tenant_id: TENANT, display_name: 'Uji', is_active: true },
    branch_members: [{ branch_id: BRANCH, role, is_active: true }],
    branches: [{ id: BRANCH, tenant_id: TENANT, name: 'Uji', is_active: true }],
    cashier_shifts: [{ id: SHIFT }],
    ...tables,
  };
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/auth/v1/user') return json({ id: USER });
      const name = url.pathname.replace('/rest/v1/', '');
      if (name.startsWith('rpc/')) {
        const body = JSON.parse(String(init?.body));
        rpcs.push({ name: name.slice(4), body });
        const answer: any = rpc?.(name.slice(4), body);
        return answer instanceof Response ? answer : json(answer ?? null);
      }
      if (init?.method === 'PATCH') writes.push({ table: name, url, body: JSON.parse(String(init.body)) });
      // Filter id=eq. seperti PostgREST, supaya pencarian satu baris realistis.
      const wanted = url.searchParams.get('id')?.match(/^eq\.(.+)/)?.[1];
      const rows = Array.isArray(all[name]) && wanted ? all[name].filter((item: any) => !item.id || item.id === wanted) : all[name] ?? [];
      const single = String(new Headers(init?.headers).get('Accept')).includes('vnd.pgrst.object');
      return json(single && Array.isArray(rows) ? rows[0] ?? null : rows);
    } },
  });
  return { admin, rpcs, writes, token: `bill-token-${++serial}` };
};
const rpcError = (message: string) => json({ message, code: 'P0001' }, 400);
const row = (id: string, extra = {}) => ({
  id, branch_id: BRANCH, order_number: `POS-${id[1]}`, order_type: 'DINE_IN', status: 'NEW', payment_status: 'UNPAID', created_at: '2026-12-29T10:00:00Z',
  subtotal_amount: 20000, total_amount: 20000, shift_id: SHIFT, source: 'POS', notes: '{}', split_table_id: null, order_items: [], ...extra,
});
const settle = (extra = {}) => ({
  branchId: BRANCH, action: 'SETTLE', requestId: REQUEST, shiftId: SHIFT,
  orders: [{ id: ORDER, expectedTotal: 20000 }, { id: OTHER, expectedTotal: 20000 }],
  tenders: [{ method: 'CASH', amount: 15000, paid: 20000 }, { method: 'QRIS', amount: 25000, paid: 25000 }], ...extra,
});

test('gabung tagihan dengan dua metode dikirim sebagai satu transaksi', async () => {
  const paidNotes = JSON.stringify({ payments: [{ method: 'CASH', amount: 15000, paid: 20000 }, { method: 'QRIS', amount: 5000, paid: 5000 }] });
  const f = fixture({ orders: [row(ORDER, { payment_status: 'PAID', notes: paidNotes }), row(OTHER)] }, () => ({ success: true }));
  const result = await handleOrderRequest('PATCH', settle(), f.token, f.admin);
  assert.equal(result.status, 200);
  assert.deepEqual(f.rpcs, [{ name: 'settle_orders', body: {
    p_branch_id: BRANCH, p_shift_id: SHIFT, p_request_id: REQUEST, p_cashier_user_id: USER,
    p_orders: [{ id: ORDER, expected_total: 20000 }, { id: OTHER, expected_total: 20000 }],
    p_tenders: [{ method: 'CASH', amount: 15000, paid: 20000 }, { method: 'QRIS', amount: 25000, paid: 25000 }],
  } }]);
  const [first, second] = result.data as Order[];
  assert.deepEqual(first.payments, [{ method: 'CASH', amount: 15000 }, { method: 'QRIS', amount: 5000 }]);
  assert.equal(second.payments, undefined);
});

test('bagi & gabung bayar menolak data tidak sah, peran dapur, dan pesanan merchant', async () => {
  for (const [payload, status] of [
    [settle({ orders: [{ id: ORDER, expectedTotal: 1 }, { id: ORDER, expectedTotal: 1 }] }), 400],
    [settle({ tenders: [{ method: 'GOPAY', amount: 1, paid: 1 }] }), 400],
    [settle({ tenders: [{ method: 'CASH', amount: 1.5, paid: 2 }] }), 400],
    [settle({ orders: [] }), 400],
    [settle({ requestId: 'x' }), 400],
  ] as const) {
    const f = fixture({ orders: [row(ORDER)] });
    assert.equal((await handleOrderRequest('PATCH', payload, f.token, f.admin)).status, status);
    assert.equal(f.rpcs.length, 0);
  }
  const kitchen = fixture({ orders: [row(ORDER)] }, undefined, 'KITCHEN');
  assert.equal((await handleOrderRequest('PATCH', settle(), kitchen.token, kitchen.admin)).status, 403);
  assert.equal((await handleOrderRequest('PATCH', settle(), '', kitchen.admin)).status, 401);
  const merchant = fixture({ orders: [row(ORDER, { notes: '{"merchantChannel":"GOFOOD"}' })] });
  assert.equal((await handleOrderRequest('PATCH', settle(), merchant.token, merchant.admin)).status, 400);
  assert.equal(kitchen.rpcs.length + merchant.rpcs.length, 0);
});

test('penolakan database menjadi pesan yang bisa ditindaklanjuti kasir', async () => {
  for (const [message, status] of [['ORDER_CHANGED', 409], ['ORDER_LOCKED', 409], ['SHIFT_CLOSED', 409], ['TENDER_MISMATCH', 400], ['lain', 500]] as const) {
    const f = fixture({ orders: [row(ORDER)] }, () => rpcError(message));
    const result = await handleOrderRequest('PATCH', settle(), f.token, f.admin);
    assert.equal(result.status, status, message);
    assert.ok(!JSON.stringify(result.data).includes(message));
  }
});

test('pisah tagihan mengirim porsi dan isi yang dilihat kasir', async () => {
  const payload = { branchId: BRANCH, action: 'SPLIT', orderId: ORDER, requestId: REQUEST, items: [{ id: ITEM, quantity: 1 }], expectedItemIds: [ITEM], customerName: ' Budi ' };
  const f = fixture({ orders: [row(ORDER), row(OTHER, { split_table_id: TABLE })] }, () => OTHER);
  const result = await handleOrderRequest('PATCH', payload, f.token, f.admin);
  assert.equal(result.status, 200);
  const data = result.data as { original: Order; split: Order };
  assert.deepEqual([data.original.id, data.split.id, data.split.isSplitBill, data.original.isSplitBill], [ORDER, OTHER, true, undefined]);
  const { p_order_number: number, ...body } = f.rpcs[0].body;
  assert.match(number, /^POS-/);
  assert.deepEqual(body, {
    p_order_id: ORDER, p_branch_id: BRANCH, p_request_id: REQUEST, p_items: [{ id: ITEM, quantity: 1 }],
    p_expected_item_ids: [ITEM], p_customer_name: 'Budi', p_actor_user_id: USER, p_cashier_name: 'Uji',
  });
  const bad = await handleOrderRequest('PATCH', { ...payload, items: [{ id: ITEM, quantity: 0 }] }, f.token, f.admin);
  assert.equal(bad.status, 400);
  assert.equal(f.rpcs.length, 1);
});

const menuRow = { id: MENU, name: 'Es Teler', category: 'MINUMAN', price: 20000, stock_count: null, is_available: false };
const save = async (source: string, quantity: number, extra: Record<string, any> = {}, order: Record<string, any> = {}) => {
  const f = fixture({
    menu_items: [menuRow], menu_item_ingredients: [], condiment_groups: [], tenant_config: [], branch_operational_config: [],
    restaurant_tables: [{ id: TABLE, number: '5', status: 'READY', self_order_enabled: true, active_order_id: null }],
    orders: [row(ORDER)], order_items: [{ id: ITEM, order_id: ORDER, menu_item_id: MENU, quantity: 2, item_name: 'Es Teler', unit_price: 20000 }], ...extra,
  }, () => ({ order_id: ORDER, created: true }));
  const result = await handleOrderRequest('POST', { branchId: BRANCH, order: {
    source, shiftId: SHIFT, tableNumber: '5', type: 'DINE_IN', items: [{ menuId: MENU, menuName: 'Es Teler', price: 20000, quantity }], ...order,
  } }, source === 'POS' ? f.token : '', f.admin);
  return { result, f };
};

test('menu habis: bill lama tetap tersimpan, tambahan dan pesanan baru ditolak', async () => {
  const same = await save('POS', 2, {}, { id: ORDER });
  assert.equal(same.result.status, 201, JSON.stringify(same.result.data));
  assert.equal(same.f.rpcs[0].name, 'checkout_order');
  const more = await save('POS', 3, {}, { id: ORDER });
  assert.equal(more.result.status, 409);
  assert.match(JSON.stringify(more.result.data), /Es Teler sedang ditandai habis/);
  assert.equal(more.f.rpcs.length, 0);
  assert.equal((await save('POS', 1, { orders: [] })).result.status, 409);
  const guest = await save('SELF_ORDER', 1, { orders: [] });
  assert.equal(guest.result.status, 409);
  assert.match(JSON.stringify(guest.result.data), /baru saja habis/);
});

test('bill pisahan disimpan ulang tanpa merebut meja; pindah meja melepas antreannya', async () => {
  const stay = await save('POS', 2, { orders: [row(ORDER, { split_table_id: TABLE })] }, { id: ORDER });
  assert.equal(stay.result.status, 201);
  assert.equal(stay.f.rpcs[0].body.p_order.table_id, null);
  assert.equal(JSON.parse(stay.f.rpcs[0].body.p_order.notes).tableNumber, '5');
  assert.equal(stay.f.writes.length, 0);
  const move = await save('POS', 2, { orders: [row(ORDER, { split_table_id: OTHER })] }, { id: ORDER });
  assert.equal(move.f.rpcs[0].body.p_order.table_id, TABLE);
  assert.deepEqual(move.f.writes.filter((write) => write.table === 'orders').map((write) => write.body), [{ split_table_id: null }]);
});

test('tanda habis menu: hanya is_available di cabang sendiri yang ditulis', async () => {
  const f = fixture({ menu_items: [{ id: MENU }] });
  const payload = { branchId: BRANCH, menuId: MENU, isAvailable: false };
  assert.deepEqual(await handleMenuAvailabilityRequest(payload, f.token, f.admin), { status: 200, data: { menuId: MENU, isAvailable: false } });
  assert.deepEqual(f.writes.map((write) => write.body), [{ is_available: false }]);
  const query = f.writes[0].url.searchParams;
  assert.deepEqual([query.get('id'), query.get('branch_id'), query.get('tenant_id')], [`eq.${MENU}`, `eq.${BRANCH}`, `eq.${TENANT}`]);
  assert.equal((await handleMenuAvailabilityRequest(payload, '', f.admin)).status, 401);
  assert.equal((await handleMenuAvailabilityRequest({ ...payload, isAvailable: 'ya' }, f.token, f.admin)).status, 400);
  const kitchen = fixture({ menu_items: [{ id: MENU }] }, undefined, 'KITCHEN');
  assert.equal((await handleMenuAvailabilityRequest(payload, kitchen.token, kitchen.admin)).status, 403);
  const gone = fixture({ menu_items: [] });
  assert.equal((await handleMenuAvailabilityRequest(payload, gone.token, gone.admin)).status, 404);
});

test('menu habis tetap tampil di HP tamu sebagai tidak tersedia', async () => {
  const result = await getPublicCatalog(BRANCH, fixture({ menu_items: [menuRow, { ...menuRow, id: ITEM, name: 'Bakso', is_available: true }] }).admin);
  const items = (result.data as any).menuItems as MenuItem[];
  assert.deepEqual(items.map((item) => [item.name, item.isAvailable]), [['Es Teler', false], ['Bakso', true]]);
});

test('menyunting menu di Inventori tidak ikut mematikan menu yang bahannya 0', () => {
  const master = { id: MENU, name: 'A', isAvailable: true, stockCount: 9 } as MenuItem;
  const edited = keepMenuMasterStock({ ...master, name: 'B', isAvailable: false, stockCount: 0 }, [master]);
  assert.deepEqual([edited.name, edited.isAvailable, edited.stockCount], ['B', true, 9]);
});

const order = (extra: Partial<Order> = {}) => ({
  id: ORDER, orderNumber: 'POS-1', customerName: 'Rina', tableNumber: '5', type: 'DINE_IN', items: [
    { id: 'a', menuId: 'a', menuName: 'Bakso', price: 1000, quantity: 3 }, { id: 'b', menuId: 'b', menuName: 'Es', price: 1000, quantity: 3 },
  ], subtotal: 6000, discount: 1000, tax: 501, total: 5501, paymentStatus: 'PAID', paymentMethod: 'CASH', createdAt: '2026-12-29T10:00:00Z', cashierName: 'Uji', ...extra,
}) as Order;

test('pembagian uang tidak pernah kehilangan atau menambah rupiah', () => {
  for (const total of [10000, 10001, 99999]) for (const people of [2, 3, 4, 5]) assert.equal(splitEvenly(total, people).reduce((a, b) => a + b), total);
  const cash = (amount: number, paid = amount) => ({ method: 'CASH' as const, amount, paid });
  assert.equal(tenderProblem([cash(4000, 10000), { method: 'QRIS', amount: 6000, paid: 6000 }], 10000), '');
  assert.match(tenderProblem([cash(4000)], 10000), /kurang Rp 6\.000/);
  assert.match(tenderProblem([cash(12000)], 10000), /Kelebihan Rp 2\.000/);
  assert.match(tenderProblem([cash(10000, 9000)], 10000), /tunai kurang/);
  assert.match(tenderProblem([cash(10000), cash(0)], 10000), /Isi jumlah/);
  assert.match(tenderProblem([cash(10000, 9_000_000)], 10000), /Kembaliannya/);
  // Angka yang sama dengan uji split_order di database.
  assert.deepEqual(previewSplit(order(), { a: 1, b: 2 }), { quantity: 3, splitTotal: 2750, remainingTotal: 2751, isValid: true });
  assert.equal(previewSplit(order(), { a: 3, b: 3 }).isValid, false);
  assert.equal(previewSplit(order(), {}).isValid, false);
});

test('laporan metode membaca bagian sebenarnya', () => {
  const split = order({ total: 5000, paymentMethod: 'QRIS', payments: [{ method: 'CASH', amount: 2000 }, { method: 'QRIS', amount: 3000 }] });
  assert.deepEqual([paidByMethod(split, 'CASH'), paidByMethod(split, 'QRIS'), paidByMethod(split, 'DEBIT'), paidNonCash(split)], [2000, 3000, 0, 3000]);
  assert.equal(formatOrderPayment(split), 'TUNAI + QRIS');
  assert.deepEqual([paidByMethod(order(), 'CASH'), paidNonCash(order()), formatOrderPayment(order())], [5501, 0, 'TUNAI']);
  const merchant = order({ merchantChannel: 'GOFOOD' });
  assert.deepEqual([paidByMethod(merchant, 'CASH'), paidNonCash(merchant)], [0, 0]);
  assert.deepEqual(parsePaymentPortions('bukan json'), []);
  assert.deepEqual(parsePaymentPortions('{"payments":[{"method":"CASH","amount":1},{"method":"CASH","amount":2}]}'), []);
});

test('struk gabungan memuat semua item, total, dan rincian metode', () => {
  const receipt = buildJointReceipt([
    order({ total: 5000, subtotal: 5000, discount: 0, tax: 0, change: 0, payments: [{ method: 'CASH', amount: 2000 }, { method: 'QRIS', amount: 3000 }] }),
    order({ id: OTHER, customerName: 'Budi', total: 4000, subtotal: 4000, discount: 0, tax: 0, change: 6000 }),
  ]);
  assert.deepEqual([receipt.total, receipt.items.length, receipt.customerName, receipt.tableNumber, receipt.change], [9000, 4, 'Rina, Budi', '5', 6000]);
  assert.deepEqual(receipt.payments, [{ method: 'CASH', amount: 6000 }, { method: 'QRIS', amount: 3000 }]);
  const text = new TextDecoder().decode(BluetoothPrinterService.generateReceiptBytes(receipt, { name: 'Uji' } as any, { paperSize: '58mm' } as any));
  for (const part of [/METODE +TUNAI \+ QRIS/, /TUNAI +Rp 6\.000/, /QRIS +Rp 3\.000/, /UANG TUNAI +Rp 12\.000/, /KEMBALI +Rp 6\.000/, /TOTAL +Rp 9\.000/]) assert.match(text, part);
  assert.ok(!text.includes('BELUM LUNAS'));
});
