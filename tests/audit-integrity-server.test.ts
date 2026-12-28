import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { handleOrderRequest } from '../src/server/orderManagement';
import { getPublicCatalog } from '../src/server/publicCatalog';
import { getPublicSelfOrderStatus } from '../src/server/publicSelfOrderStatus';

// Transport tiruan: tidak pernah menyentuh Supabase sungguhan.
const BRANCH = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const ORDER = '55555555-5555-4555-8555-555555555555';
const ITEM = '66666666-6666-4666-8666-666666666666';
const SHIFT = '77777777-7777-4777-8777-777777777777';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

let serial = 0;
const fixture = (tables: Record<string, unknown>, rpc?: (name: string, body: any) => unknown, failing: string[] = []) => {
  const rpcs: Array<{ name: string; body: any }> = [];
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/auth/v1/user') return json({ id: USER });
      const name = pathname.replace('/rest/v1/', '');
      if (name.startsWith('rpc/')) {
        const body = JSON.parse(String(init?.body));
        rpcs.push({ name: name.slice(4), body });
        return json(rpc?.(name.slice(4), body) ?? null);
      }
      if (failing.includes(name)) return json({ message: 'fixture failure', code: '57014' }, 500);
      const rows = tables[name] ?? [];
      const single = String(new Headers(init?.headers).get('Accept')).includes('vnd.pgrst.object');
      return json(single && Array.isArray(rows) ? rows[0] ?? null : rows);
    } },
  });
  return { admin, rpcs, token: `audit-token-${++serial}` };
};
const staff = {
  user_profiles: { tenant_id: TENANT, display_name: 'Uji', is_active: true },
  branch_members: [{ branch_id: BRANCH, role: 'KASIR', is_active: true }],
};
const orderRow = {
  id: ORDER, branch_id: BRANCH, order_number: 'SO-1', order_type: 'DINE_IN', status: 'ACCEPTED', payment_status: 'UNPAID',
  created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T10:00:00Z', subtotal_amount: 20000, total_amount: 20000,
  shift_id: SHIFT, source: 'SELF_ORDER', cashier_name: 'Rahasia', notes: '{}', order_items: [],
};

test('pembayaran ditolak bila total di kasir sudah tidak sama', async () => {
  const f = fixture({ ...staff, orders: [orderRow] }, () => ({ success: false, error: 'ORDER_CHANGED' }));
  const result = await handleOrderRequest('PATCH', {
    branchId: BRANCH, orderId: ORDER, action: 'PAY', paymentMethod: 'CASH', paidAmount: 50000, paidShiftId: SHIFT, expectedTotal: 20000,
  }, f.token, f.admin);
  assert.equal(result.status, 409);
  assert.equal(f.rpcs[0].name, 'finalize_order_payment');
  assert.equal(f.rpcs[0].body.p_expected_total, 20000);
});

test('status dapur hanya mengirim item yang terlihat di stasiun itu', async () => {
  const f = fixture(staff, () => ({ status: 'COOKING', remaining: 1 }));
  const result = await handleOrderRequest('PATCH', {
    branchId: BRANCH, orderId: ORDER, status: 'COMPLETED', shiftId: SHIFT, itemIds: [ITEM, 'bukan-uuid'],
  }, f.token, f.admin);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { success: true, status: 'COOKING', remaining: 1 });
  assert.deepEqual(f.rpcs, [{ name: 'set_kitchen_progress', body: {
    p_order_id: ORDER, p_branch_id: BRANCH, p_status: 'COMPLETED', p_item_ids: [ITEM], p_shift_id: SHIFT,
  } }]);
});

test('status pesanan untuk tamu tidak memuat nama kasir dan shift', async () => {
  const f = fixture({ orders: [orderRow] });
  const result = await handleOrderRequest('GET', { branchId: BRANCH, orderId: ORDER }, '', f.admin);
  const data = result.data as Record<string, unknown>;
  assert.equal(data.total, 20000);
  ['cashierName', 'shiftId', 'createdShiftId', 'paidShiftId', 'completedShiftId'].forEach((key) => assert.ok(!(key in data), key));
});

const publicTables = {
  branches: [{ id: BRANCH, tenant_id: TENANT, name: 'Uji', code: 'U-001', address: 'Jalan', is_active: true }],
  menu_items: [{ id: ITEM, name: 'Bakso', category: 'BAKSO', price: 1, stock_count: 1 }],
  restaurant_tables: [{ id: ITEM, number: '9', capacity: 2, status: 'READY', self_order_enabled: true, active_order_id: ORDER }],
  tenant_config: [{
    landing_page: { name: 'Bakso', landingHeadline: 'Halo', gpsLatitude: 1 },
    attendance_config: { gpsLatitude: -6.5, maxPinAttempts: 5 }, shift_config: { shiftScheduleCashier: '08-16' }, finance_config: { merchantFees: { GOFOOD: 20 } },
  }],
  branch_operational_config: [{ profile_overrides: { phone: '08', gpsLongitude: 106.7, landingPromos: [{ title: 'A' }] } }],
};

test('katalog publik tidak membocorkan ID pesanan dan pengaturan internal', async () => {
  const result = await getPublicCatalog(BRANCH, fixture(publicTables).admin);
  assert.equal(result.status, 200);
  const text = JSON.stringify(result.data);
  assert.ok(!text.includes(ORDER), 'id pesanan aktif');
  ['gpsLatitude', 'gpsLongitude', 'maxPinAttempts', 'shiftScheduleCashier', 'merchantFees'].forEach((key) => assert.ok(!text.includes(key), key));
  assert.ok(text.includes('landingHeadline') && text.includes('landingPromos'));
  assert.equal((result.data as any).tables[0].status, 'OCCUPIED');
});

test('gangguan database dilaporkan sebagai gangguan, bukan kasir tutup', async () => {
  await assert.rejects(async () => getPublicSelfOrderStatus(BRANCH, fixture(publicTables, undefined, ['cashier_shifts']).admin));
  await assert.rejects(async () => getPublicCatalog(BRANCH, fixture(publicTables, undefined, ['menu_items']).admin));
});
