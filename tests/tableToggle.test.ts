import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleTableSessionRequest } from '../src/server/tableSession';
import { getTablePresentation } from '../src/utils/tablePresentation';
import { buildBranchSelfOrderUrl } from '../src/utils/selfOrderUrl';

const BRANCH = '11111111-1111-4111-8111-111111111111';
const row = (extra: Record<string, unknown> = {}): any => ({
  id: 't5', number: '5', capacity: 4, branch_id: BRANCH, status: 'DISABLED', self_order_enabled: false, active_order_id: null, ...extra,
});

/** Tiruan Supabase secukupnya; `beforeWrite` meniru order yang masuk di antara baca dan tulis. */
const fakeAdmin = (table: any, beforeWrite?: () => void) => ({
  auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) },
  from: (name: string) => {
    const rows = name === 'restaurant_tables' ? [table] : [{ user_id: 'u1', branch_id: BRANCH, role: 'KASIR', is_active: true }];
    const filters: Array<(value: any) => boolean> = [];
    let patch: any = null;
    const run = () => {
      if (patch) beforeWrite?.();
      const hit = rows.find((value) => filters.every((filter) => filter(value)));
      if (hit && patch) Object.assign(hit, patch);
      return { data: hit ? structuredClone(hit) : null, error: null };
    };
    const query: any = {
      select: () => query,
      update: (value: any) => { patch = value; return query; },
      eq: (key: string, value: any) => { filters.push((item) => item[key] === value); return query; },
      is: (key: string, value: any) => { filters.push((item) => (item[key] ?? null) === value); return query; },
      maybeSingle: async () => run(),
      single: async () => run(),
    };
    return query;
  },
}) as any;
const toggle = (admin: any, enabled: boolean) =>
  handleTableSessionRequest({ branchId: BRANCH, tableNumber: '5', action: 'SET_ENABLED', enabled }, 'token', admin) as Promise<any>;

test('satu ketukan mengaktifkan meja (hijau), ketukan berikutnya mematikan (abu)', async () => {
  const table = row();
  const on = await toggle(fakeAdmin(table), true);
  assert.equal(getTablePresentation(on.data.table).state, 'READY');
  const off = await toggle(fakeAdmin(table), false);
  assert.equal(getTablePresentation(off.data.table).state, 'OFF');
});

test('meja merah tidak bisa dimatikan', async () => {
  const table = row({ status: 'OCCUPIED', self_order_enabled: true, active_order_id: 'order-1' });
  assert.equal((await toggle(fakeAdmin(table), false)).status, 409);
  assert.equal(table.active_order_id, 'order-1');
});

test('order yang masuk tepat saat kasir mematikan meja tidak kehilangan bill', async () => {
  const table = row({ status: 'READY', self_order_enabled: true });
  const admin = fakeAdmin(table, () => Object.assign(table, { status: 'OCCUPIED', active_order_id: 'order-2' }));
  assert.equal((await toggle(admin, false)).status, 409);
  assert.deepEqual([table.status, table.active_order_id, table.self_order_enabled], ['OCCUPIED', 'order-2', true]);
});

test('meja lunas tampil abu, bukan merah atau hijau', () => {
  const state = getTablePresentation({ id: 't5', number: '5', capacity: 4, status: 'DISABLED', isSelfOrderEnabled: false }).state;
  assert.equal(state, 'OFF');
});

test('QR permanen: alamat yang sudah dicetak tidak berubah', () => {
  assert.equal(buildBranchSelfOrderUrl('https://pos.example.test', BRANCH, undefined, 'BGR-01'), 'https://pos.example.test/pesan/01');
});
