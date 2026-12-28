import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { handleOrderRequest, resolveSavedOrderStatus } from '../src/server/orderManagement';
import { isIncomingSettled, needsStaffAcceptance } from '../src/utils/orderIncomingRules';
import { pickLatestOrder, resolveSelfOrderStage, selfOrderPollDelay } from '../src/utils/selfOrderProgress';
import type { Order } from '../src/types/pos';

// Data buatan; transport Supabase dipalsukan dan tidak pernah menyentuh jaringan.
const BRANCH = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function fixture({ role = 'KASIR', status = 'NEW', source = 'SELF_ORDER', total = 30000, exists = true } = {}) {
  const row = {
    id: ORDER, order_number: 'SO-1', customer_name: 'Tamu', table_id: null, order_type: 'DINE_IN', subtotal_amount: total,
    discount_amount: 0, tax_amount: 0, total_amount: total, payment_method: null, payment_status: 'UNPAID', paid_amount: null,
    change_amount: null, status, created_at: '2026-12-28T05:00:00Z', updated_at: '2026-12-28T05:00:00Z', branch_id: BRANCH,
    source, notes: null, order_items: [],
  };
  const writes: Array<{ params: URLSearchParams; body: any }> = [];
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/auth/v1/user') return json({ id: USER });
      if (url.pathname === '/rest/v1/user_profiles') return json({ tenant_id: TENANT, display_name: 'Uji', is_active: true });
      if (url.pathname === '/rest/v1/branch_members') return json([{ branch_id: BRANCH, role, is_active: true }]);
      if (url.pathname === '/rest/v1/orders') {
        if (init?.method !== 'PATCH') return json(exists ? [row] : []);
        const body = JSON.parse(String(init.body));
        writes.push({ params: url.searchParams, body });
        // Tiru penyaringan database: hanya baris yang cocok yang berubah.
        const match = (key: string, value: unknown) => !url.searchParams.has(key) || url.searchParams.get(key) === `eq.${value}`;
        if (match('status', row.status) && match('total_amount', row.total_amount) && ['SELF_ORDER', 'MERCHANT_API'].includes(row.source)) Object.assign(row, body);
        return new Response(null, { status: 204 });
      }
      return assert.fail(`Unexpected Supabase request: ${url.pathname}`);
    } },
  });
  return { admin, writes, row };
}
const accept = (f: ReturnType<typeof fixture>, extra: Record<string, unknown> = {}, token = 'token') =>
  handleOrderRequest('PATCH', { action: 'ACCEPT', branchId: BRANCH, orderId: ORDER, ...extra }, token, f.admin);

test('kasir menerima: status ACCEPTED, dapur tetap melihat NEW', async () => {
  const f = fixture();
  const result = await accept(f, { expectedTotal: 30000 });
  assert.equal(result.status, 200);
  assert.deepEqual(f.writes[0].body, { status: 'ACCEPTED' });
  assert.equal(f.writes[0].params.get('branch_id'), `eq.${BRANCH}`);
  assert.equal(f.writes[0].params.get('status'), 'eq.NEW');
  assert.equal((result.data as Order).status, 'NEW');
  assert.equal((result.data as Order).isAccepted, true);
  // Ketukan kedua atau dari perangkat lain tetap berhasil.
  assert.equal((await accept(f)).status, 200);
});

test('tambahan pelanggan yang belum terlihat kasir tidak ikut diterima', async () => {
  const f = fixture({ total: 45000 });
  assert.equal((await accept(f, { expectedTotal: 30000 })).status, 409);
  assert.equal(f.row.status, 'NEW');
});

test('menerima tidak memundurkan pesanan yang sudah dimasak', async () => {
  const f = fixture({ status: 'COOKING' });
  const result = await accept(f);
  assert.equal(result.status, 200);
  assert.equal((result.data as Order).status, 'COOKING');
  assert.equal(f.row.status, 'COOKING');
});

test('batal, tidak ada, dan tanpa hak akses ditolak', async () => {
  assert.equal((await accept(fixture({ status: 'CANCELLED' }))).status, 409);
  assert.equal((await accept(fixture({ exists: false }))).status, 404);
  assert.equal((await accept(fixture(), { orderId: 'bukan-uuid' })).status, 400);
  for (const [f, token, status] of [[fixture(), '', 401], [fixture({ role: 'STAFF' }), 'token', 403]] as const) {
    assert.equal((await accept(f, {}, token)).status, status);
    assert.equal(f.writes.length, 0);
  }
});

test('menyimpan ulang bill tidak menghapus tanda diterima', () => {
  assert.equal(resolveSavedOrderStatus('NEW', 'UNPAID', 'ACCEPTED'), 'ACCEPTED');
  assert.equal(resolveSavedOrderStatus('COMPLETED', 'PAID', 'ACCEPTED'), 'COMPLETED');
});

test('daftar belum diterima mengikuti perangkat lain dan mengabaikan salinan lama', () => {
  const base = { source: 'SELF_ORDER', status: 'NEW', paymentStatus: 'UNPAID', updatedAt: '2026-12-28T05:00:00Z' };
  assert.equal(needsStaffAcceptance(base), true);
  assert.equal(needsStaffAcceptance({ ...base, source: 'POS' }), false);
  assert.equal(needsStaffAcceptance({ ...base, isAccepted: true }), false);
  const entry = { updatedAt: base.updatedAt };
  assert.equal(isIncomingSettled(entry, base), false);
  assert.equal(isIncomingSettled(entry, { ...base, isAccepted: true }), true);
  assert.equal(isIncomingSettled(entry, { ...base, status: 'COOKING' }), true);
  assert.equal(isIncomingSettled(entry, { ...base, paymentStatus: 'PAID' }), true);
  // Merchant sudah lunas sejak masuk; tetap harus diterima.
  assert.equal(isIncomingSettled(entry, { ...base, source: 'MERCHANT_API', paymentStatus: 'PAID' }), false);
  assert.equal(isIncomingSettled(entry, { ...base, isAccepted: true, updatedAt: '2026-12-28T04:00:00Z' }), false);
});

test('tahap di HP tamu dan jeda pengecekan', () => {
  const stage = (status: string, isAccepted = false, paymentStatus = 'UNPAID') => resolveSelfOrderStage({ status, isAccepted, paymentStatus } as Order);
  assert.equal(stage('NEW'), 'WAITING');
  assert.equal(stage('NEW', true), 'ACCEPTED');
  assert.equal(stage('NEW', false, 'PAID'), 'ACCEPTED');
  assert.equal(stage('COOKING'), 'COOKING');
  assert.equal(stage('COMPLETED'), 'READY');
  assert.equal(stage('CANCELLED'), 'CANCELLED');
  assert.equal(selfOrderPollDelay('WAITING', false, 0), 5_000);
  assert.ok(selfOrderPollDelay('WAITING', false, 600_000)! > 5_000);
  assert.equal(selfOrderPollDelay('CANCELLED', false, 0), null);
  assert.equal(selfOrderPollDelay('READY', true, 0), null);
  assert.ok(selfOrderPollDelay('READY', false, 0));
});

test('status dari server mengalahkan salinan saat mengirim', () => {
  const sent = { id: 'a', status: 'NEW', updatedAt: '2026-12-28T05:00:00Z' } as Order;
  const polled = { ...sent, status: 'COOKING', updatedAt: '2026-12-28T05:02:00Z' } as Order;
  assert.equal(pickLatestOrder(sent, polled), polled);
  assert.equal(pickLatestOrder(polled, sent), polled);
  assert.equal(pickLatestOrder(undefined, sent), sent);
});
