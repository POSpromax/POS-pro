import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { handleOrderRequest, resolveSavedOrderStatus } from '../src/server/orderManagement';

// Synthetic fixtures only. The SDK's real query builder is used with a mocked
// transport: these tests never connect to Supabase or mutate operational data.
const BRANCH = '11111111-1111-4111-8111-111111111111';
const OTHER_BRANCH = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const FIRST = '55555555-5555-4555-8555-555555555555';
const SECOND = '66666666-6666-4666-8666-666666666666';
const SHIFT = '77777777-7777-4777-8777-777777777777';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});

const order = (id = FIRST, branchId = BRANCH) => ({
  id, branch_id: branchId, order_number: 'TEST-001', daily_number: 1,
  order_type: 'DINE_IN', status: 'ACCEPTED', payment_status: 'UNPAID',
  created_at: '2026-10-09T08:00:00.000Z', updated_at: '2026-10-09T08:05:00.000Z',
  subtotal_amount: 20000, total_amount: 20000, shift_id: SHIFT,
  source: 'POS', restaurant_tables: { number: 'T-01' },
  notes: JSON.stringify({ customerNotes: 'Fixture only' }),
  order_items: [{
    id: `${id}-item`, order_id: id, menu_item_id: 'test-menu', item_name: 'Test item',
    unit_price: 10000, quantity: 2, kitchen_status: 'PENDING',
    notes: 'No salt', modifiers: [{ optionId: 'fixture', quantity: 1 }],
    created_at: '2026-10-09T08:00:00.000Z',
  }],
});

let fixtureNumber = 0;
function fixture(options: {
  memberships?: Array<{ branch_id: string; role: string; is_active: boolean }>;
  orders?: (url: URL) => Response;
  rpc?: (url: URL, init?: RequestInit) => Response;
} = {}) {
  const calls: Array<{ url: URL; method: string; body: unknown }> = [];
  const state = { active: true };
  const token = `fixture-token-${++fixtureNumber}`;
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, method: init?.method || 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.pathname === '/auth/v1/user') return json({ id: USER });
      if (url.pathname === '/rest/v1/user_profiles') {
        return json({ tenant_id: TENANT, display_name: 'Fixture', is_active: state.active });
      }
      if (url.pathname === '/rest/v1/branch_members') {
        return json(options.memberships ?? [{ branch_id: BRANCH, role: 'OWNER', is_active: true }]);
      }
      if (url.pathname === '/rest/v1/orders') {
        assert.equal(url.searchParams.get('branch_id'), `eq.${BRANCH}`);
        return options.orders?.(url) ?? json([order()]);
      }
      if (url.pathname.startsWith('/rest/v1/rpc/') && options.rpc) return options.rpc(url, init);
      assert.fail(`Unexpected Supabase request: ${url.pathname}`);
    } },
  });
  const reads = () => calls.filter((call) => call.url.pathname === '/rest/v1/orders');
  return { admin, token, calls, state, reads };
}

test('single-order read embeds ordered items and preserves the public response model', async () => {
  const f = fixture();
  const result = await handleOrderRequest('GET', { branchId: BRANCH, orderId: FIRST }, '', f.admin);
  assert.equal(result.status, 200);
  assert.equal(f.calls.length, 1, 'no second order_items request');
  const query = f.reads()[0].url.searchParams;
  assert.equal(query.get('id'), `eq.${FIRST}`);
  assert.match(query.get('select')!, /order_items!order_items_order_id_fkey\(id,order_id,/);
  assert.equal(query.get('order_items.order'), 'created_at.asc');
  const data = result.data as any;
  assert.equal(data.branchId, BRANCH);
  assert.equal(data.status, 'NEW');
  assert.equal(data.tableNumber, 'T-01');
  assert.equal(data.notes, 'Fixture only');
  assert.equal(data.items[0].quantity, 2);
  assert.equal(data.items[0].status, 'PENDING');
  assert.deepEqual(data.items[0].selectedCondiments, [{ optionId: 'fixture', quantity: 1 }]);
});

test('summary excludes item selection; missing public order is null', async () => {
  const f = fixture();
  const result = await handleOrderRequest('GET', { branchId: BRANCH, orderId: FIRST, summary: '1' }, '', f.admin);
  assert.equal(result.status, 200);
  assert.doesNotMatch(f.reads()[0].url.searchParams.get('select')!, /order_items/);
  assert.equal(f.reads()[0].url.searchParams.has('order_items.order'), false);
  assert.deepEqual((result.data as any).items, []);
  const missing = fixture({ orders: () => json([]) });
  const absent = await handleOrderRequest('GET', { branchId: BRANCH, orderId: SECOND }, '', missing.admin);
  assert.equal(absent.status, 200);
  assert.equal(absent.data, null);
});

test('realtime batch reads multiple IDs with one branch-scoped query and deduplicates IDs', async () => {
  const f = fixture({ orders: () => json([order(FIRST), order(SECOND)]) });
  const result = await handleOrderRequest('GET', { branchId: BRANCH, orderIds: `${FIRST},${SECOND},${FIRST}` }, f.token, f.admin);
  assert.equal(result.status, 200);
  assert.equal(f.reads().length, 1);
  assert.equal(f.calls.length, 4, 'one fresh auth/profile/membership sequence plus one data query');
  assert.equal(f.reads()[0].url.searchParams.get('id'), `in.(${FIRST},${SECOND})`);
  assert.deepEqual((result.data as any[]).map((row) => row.id), [FIRST, SECOND]);
  assert.ok((result.data as any[]).every((row) => row.items.length === 1));
});

test('batch cannot use public single-order tracking to bypass authorization', async () => {
  const f = fixture();
  for (const payload of [
    { branchId: BRANCH, orderIds: FIRST },
    { branchId: BRANCH, orderIds: FIRST, orderId: FIRST },
  ]) {
    const result = await handleOrderRequest('GET', payload, '', f.admin);
    assert.equal(result.status, 401);
  }
  assert.equal(f.calls.length, 0);
});

test('batch denies another branch, inactive membership, and inactive profile', async () => {
  const other = fixture();
  assert.equal((await handleOrderRequest('GET', { branchId: OTHER_BRANCH, orderIds: FIRST }, other.token, other.admin)).status, 401);
  assert.equal(other.reads().length, 0);
  const inactive = fixture({ memberships: [{ branch_id: BRANCH, role: 'KASIR', is_active: false }] });
  assert.equal((await handleOrderRequest('GET', { branchId: BRANCH, orderIds: FIRST }, inactive.token, inactive.admin)).status, 401);
  assert.equal(inactive.reads().length, 0);
  const disabled = fixture();
  disabled.state.active = false;
  assert.equal((await handleOrderRequest('GET', { branchId: BRANCH, orderIds: FIRST }, disabled.token, disabled.admin)).status, 401);
  assert.equal(disabled.reads().length, 0);
});

test('batch rejects malformed IDs, more than eight IDs, and conflicting filters', async () => {
  const f = fixture();
  for (const payload of [
    { orderIds: '' }, { orderIds: [] }, { orderIds: 'not-a-uuid' },
    { orderIds: `${FIRST},` }, { orderIds: Array(9).fill(FIRST).join(',') },
    { orderIds: FIRST, orderId: FIRST }, { orderIds: FIRST, since: '2026-10-09' },
    { orderIds: FIRST, from: '2026-10-09' }, { orderIds: FIRST, to: '2026-10-10' },
    { orderIds: FIRST, shiftId: SHIFT },
  ]) {
    const result = await handleOrderRequest('GET', { branchId: BRANCH, ...payload }, f.token, f.admin);
    assert.equal(result.status, 400, JSON.stringify(payload));
  }
  assert.equal(f.reads().length, 0);
});

test('incremental reads retain the server cursor and need only one data query', async () => {
  const f = fixture();
  const since = '2026-10-09T07:59:00.000Z';
  const result = await handleOrderRequest('GET', { branchId: BRANCH, since }, f.token, f.admin);
  assert.equal(result.status, 200);
  assert.equal(f.reads().length, 1);
  assert.equal(f.reads()[0].url.searchParams.get('updated_at'), `gt.${since}`);
  assert.equal(f.reads()[0].url.searchParams.get('order'), 'updated_at.desc');
  assert.equal(f.reads()[0].url.searchParams.get('limit'), '200');
});

test('bootstrap retains older open orders and deduplicates overlapping snapshots in two queries', async () => {
  const oldOpen = { ...order(SECOND), created_at: '2026-10-08T08:00:00.000Z' };
  const f = fixture({ orders: (url) => json(url.searchParams.has('or') ? [oldOpen, order()] : [order()]) });
  const result = await handleOrderRequest('GET', { branchId: BRANCH }, f.token, f.admin);
  assert.equal(result.status, 200);
  assert.equal(f.reads().length, 2);
  assert.deepEqual((result.data as any[]).map((row) => row.id), [FIRST, SECOND]);
  assert.ok((result.data as any[]).every((row) => row.items.length === 1));
  assert.equal(f.reads().find((call) => call.url.searchParams.has('or'))!.url.searchParams.get('status'), 'neq.CANCELLED');
});

test('bootstrap keeps unpaid bills of any age but bounds the paid kitchen backlog', async () => {
  const f = fixture();
  const result = await handleOrderRequest('GET', { branchId: BRANCH }, f.token, f.admin);
  assert.equal(result.status, 200);
  const open = f.reads().find((call) => call.url.searchParams.has('or'))!.url.searchParams;
  assert.equal(open.get('status'), 'neq.CANCELLED');
  const or = open.get('or')!;

  // Tagihan yang belum lunas adalah bill terbuka: harus ikut berapa pun umurnya.
  assert.match(or, /payment_status\.neq\.PAID/);

  // Hanya order LUNAS yang dapurnya belum selesai yang dibatasi jendela waktu.
  const windowed = or.match(/and\(status\.neq\.COMPLETED,created_at\.gte\."([^"]+)"\)/);
  assert.ok(windowed, `filter jendela dapur tidak ditemukan pada: ${or}`);
  const ageMs = Date.now() - Date.parse(windowed[1]);
  assert.ok(
    ageMs > 36 * 3600_000 && ageMs < 60 * 3600_000,
    `cutoff backlog dapur di luar dugaan (~2 hari): ${windowed[1]}`,
  );

  // Batas umur TIDAK boleh bocor ke cabang tagihan belum lunas; kalau bocor,
  // bill lama yang belum dibayar akan hilang dari antrean kasir.
  assert.doesNotMatch(or.replace(/and\([^)]*\)/, ''), /created_at/);
});

test('an order save cannot write COMPLETED while the bill is unpaid, nor rewind the kitchen', () => {
  // Inilah yang membuat satu order jadi COMPLETED permanen tanpa pernah dibayar:
  // tab kasir menyimpan ulang hold order sambil mengirim balik status lamanya.
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'UNPAID', 'COMPLETED'), 'COMPLETED');
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'UNPAID', 'COOKING'), 'COOKING');
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'UNPAID', ''), 'NEW');

  // Status dapur milik KDS: jalur simpan tidak boleh memundurkannya dari tab stale.
  assert.equal(resolveSavedOrderStatus('NEW', 'UNPAID', 'COOKING'), 'COOKING');
  assert.equal(resolveSavedOrderStatus('COOKING', 'UNPAID', 'READY'), 'READY');

  // Menutup order saat pembayaran diselesaikan di permintaan yang sama tetap sah.
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'PAID', 'COOKING'), 'COMPLETED');
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'PAID', ''), 'COMPLETED');

  // Order baru biasa tetap mulai dari NEW, dan status ngawur ditolak.
  assert.equal(resolveSavedOrderStatus('NEW', 'UNPAID', ''), 'NEW');
  assert.equal(resolveSavedOrderStatus('BOGUS', 'UNPAID', ''), 'NEW');
});

test('report pagination and shift-attribution filters remain unchanged', async () => {
  const f = fixture();
  const result = await handleOrderRequest('GET', {
    branchId: BRANCH, from: '2026-10-08', to: '2026-10-10', page: '1', pageSize: '500',
  }, f.token, f.admin);
  assert.equal(result.status, 200);
  const query = f.reads()[0].url.searchParams;
  assert.deepEqual(query.getAll('created_at'), ['gte.2026-10-08T00:00:00.000Z', 'lt.2026-10-10T00:00:00.000Z']);
  assert.equal(query.get('offset'), '500');
  assert.equal(query.get('limit'), '500');
  const audit = await handleOrderRequest('GET', { branchId: BRANCH, shiftId: SHIFT, summary: '1' }, f.token, f.admin);
  assert.equal(audit.status, 200);
  assert.equal(f.reads()[1].url.searchParams.get('or'), `(paid_shift_id.eq.${SHIFT},completed_shift_id.eq.${SHIFT})`);
  assert.doesNotMatch(f.reads()[1].url.searchParams.get('select')!, /order_items/);
});

test('batch data errors are errors, not an empty successful deletion snapshot', async () => {
  const f = fixture({ orders: () => json({ message: 'fixture failure', code: '42501' }, 403) });
  const result = await handleOrderRequest('GET', { branchId: BRANCH, orderIds: FIRST }, f.token, f.admin);
  assert.equal(result.status, 500);
  assert.equal(Array.isArray(result.data), false);
});

test('payment still verifies fresh authorization and uses only the immutable payment RPC', async () => {
  const f = fixture({ rpc: (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/finalize_order_payment');
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.p_branch_id, BRANCH);
    assert.equal(payload.p_order_id, FIRST);
    assert.equal(payload.p_paid_shift_id, SHIFT);
    return json({ success: true });
  } });
  await handleOrderRequest('GET', { branchId: BRANCH, orderIds: FIRST }, f.token, f.admin);
  const result = await handleOrderRequest('PATCH', {
    branchId: BRANCH, orderId: FIRST, action: 'PAY', paymentMethod: 'CASH', paidAmount: 20000, paidShiftId: SHIFT,
  }, f.token, f.admin);
  assert.equal(result.status, 200);
  assert.equal(f.calls.filter((call) => call.url.pathname === '/auth/v1/user').length, 2);
  assert.equal(f.calls.filter((call) => call.url.pathname === '/rest/v1/user_profiles').length, 2);
  assert.equal(f.calls.filter((call) => call.url.pathname === '/rest/v1/branch_members').length, 2);
  assert.equal(f.calls.filter((call) => call.method !== 'GET').length, 1, 'no item or stock writes outside RPC');
  assert.equal(f.reads().length, 2, 'one query per read, including after payment');
});

test('a warm GET cache cannot authorize mutation after profile revocation', async () => {
  const f = fixture();
  await handleOrderRequest('GET', { branchId: BRANCH, orderIds: FIRST }, f.token, f.admin);
  f.state.active = false;
  const result = await handleOrderRequest('PATCH', { branchId: BRANCH, orderId: FIRST, status: 'COOKING' }, f.token, f.admin);
  assert.equal(result.status, 401);
  assert.equal(f.calls.filter((call) => call.method !== 'GET').length, 0);
});
