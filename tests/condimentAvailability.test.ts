import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { handleCondimentAvailabilityRequest } from '../src/server/condimentAvailability';
import { handleOrderRequest } from '../src/server/orderManagement';
import { minimumChoices } from '../src/components/POS/CondimentSelectionModal';
import { applyUnavailableOptions, countUnavailableOptions, setOptionsAvailability, summarizeCondimentOptions } from '../src/utils/condimentUtils';
import type { CondimentGroup } from '../src/types/pos';

// Data buatan; transport Supabase dipalsukan dan tidak pernah menyentuh jaringan.
const BRANCH = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const GROUP = '55555555-5555-4555-8555-555555555555';
const OPTION = '66666666-6666-4666-8666-666666666666';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function fixture({ role = 'KASIR', memberActive = true, profileActive = true, groups = [{ id: GROUP }], updated = [{ id: OPTION }] } = {}) {
  const writes: Array<{ url: URL; body: unknown }> = [];
  const reads: URL[] = [];
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/auth/v1/user') return json({ id: USER });
      reads.push(url);
      if (url.pathname === '/rest/v1/user_profiles') return json({ tenant_id: TENANT, is_active: profileActive });
      if (url.pathname === '/rest/v1/branch_members') return json(role ? { role, is_active: memberActive } : null);
      if (url.pathname === '/rest/v1/condiment_groups') return json(groups);
      if (url.pathname === '/rest/v1/condiment_options') {
        assert.equal(init?.method, 'PATCH');
        writes.push({ url, body: JSON.parse(String(init?.body)) });
        return json(updated);
      }
      return assert.fail(`Unexpected Supabase request: ${url.pathname}`);
    } },
  });
  return { admin, writes, reads };
}

test('kasir menandai satu topping habis: hanya is_available opsi di cabangnya yang ditulis', async () => {
  const f = fixture();
  const result = await handleCondimentAvailabilityRequest({ branchId: BRANCH, optionId: OPTION, isAvailable: false }, 'token', f.admin);
  assert.deepEqual(result, { status: 200, data: { optionIds: [OPTION], isAvailable: false } });
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].body, { is_available: false });
  assert.equal(f.writes[0].url.searchParams.get('id'), `eq.${OPTION}`);
  assert.equal(f.writes[0].url.searchParams.get('group_id'), `in.(${GROUP})`);
  const groupRead = f.reads.find((url) => url.pathname.endsWith('/condiment_groups'))!;
  assert.equal(groupRead.searchParams.get('branch_id'), `eq.${BRANCH}`);
  assert.equal(groupRead.searchParams.get('tenant_id'), `eq.${TENANT}`);
});

test('RESTORE_ALL hanya menyentuh opsi yang habis', async () => {
  const f = fixture();
  const result = await handleCondimentAvailabilityRequest({ branchId: BRANCH, action: 'RESTORE_ALL' }, 'token', f.admin);
  assert.equal(result.status, 200);
  assert.deepEqual(f.writes[0].body, { is_available: true });
  assert.equal(f.writes[0].url.searchParams.get('is_available'), 'eq.false');
});

test('tanpa hak akses atau data sah tidak ada yang ditulis', async () => {
  const valid = { branchId: BRANCH, optionId: OPTION, isAvailable: false };
  const cases: Array<[ReturnType<typeof fixture>, Record<string, unknown>, string, number]> = [
    [fixture(), valid, '', 401],
    [fixture({ role: 'KITCHEN' }), valid, 'token', 403],
    [fixture({ role: '' }), valid, 'token', 403],
    [fixture({ memberActive: false }), valid, 'token', 403],
    [fixture({ profileActive: false }), valid, 'token', 403],
    [fixture({ groups: [] }), valid, 'token', 404],
    [fixture(), { ...valid, optionId: 'bukan-uuid' }, 'token', 400],
    [fixture(), { branchId: BRANCH, optionId: OPTION }, 'token', 400],
  ];
  for (const [f, payload, token, status] of cases) {
    assert.equal((await handleCondimentAvailabilityRequest(payload, token, f.admin)).status, status);
    assert.equal(f.writes.length, 0);
  }
  // Opsi milik cabang lain tidak cocok dengan filter grup: tidak ada baris berubah.
  const other = fixture({ updated: [] });
  assert.equal((await handleCondimentAvailabilityRequest(valid, 'token', other.admin)).status, 404);
});

const isian = (): CondimentGroup => ({
  id: 'g', name: 'ISIAN', mode: 'ADD_ON', required: true, minSelect: 1, maxSelect: 7, isActive: true,
  selfOrderCampurOptions: ['MIE', 'BIHUN', 'SAWI'],
  options: ['MIE', 'BIHUN', 'SAWI', 'KWETIAW'].map((name) => ({ id: name, name, price: 0, isAvailable: true })),
} as CondimentGroup);

test('status dari server diterapkan; tanpa perubahan referensi tetap sama', () => {
  const groups = [isian()];
  assert.equal(applyUnavailableOptions(groups, []), groups);
  assert.equal(applyUnavailableOptions(groups, undefined), groups);
  const next = applyUnavailableOptions(groups, ['MIE']);
  assert.equal(countUnavailableOptions(next), 1);
  assert.equal(countUnavailableOptions(groups), 0);
  assert.equal(countUnavailableOptions(setOptionsAvailability(next, ['MIE'], true)), 0);
  assert.equal(countUnavailableOptions(applyUnavailableOptions(next, [])), 0);
});

test('racikan Campur mengikuti isi yang tersisa', () => {
  const next = applyUnavailableOptions([isian()], ['MIE']);
  assert.equal(summarizeCondimentOptions({ groupName: 'ISIAN', options: ['BIHUN', 'SAWI'] }, next), 'CAMPUR');
});

test('grup wajib yang seluruh opsinya habis tidak mengunci self-order', () => {
  const [some] = applyUnavailableOptions([isian()], ['MIE']);
  const [none] = applyUnavailableOptions([isian()], ['MIE', 'BIHUN', 'SAWI', 'KWETIAW']);
  assert.equal(minimumChoices(some, true), 1);
  assert.equal(minimumChoices(none, true), 0);
  assert.equal(minimumChoices(some, false), 0);
});

const MENU = '77777777-7777-4777-8777-777777777777';
const SHIFT = '88888888-8888-4888-8888-888888888888';
const TABLE = '99999999-9999-4999-8999-999999999999';

/** Server order dengan satu menu bakso, grup ISIAN wajib, dan MIE yang habis. */
async function placeOrder(source: 'POS' | 'SELF_ORDER', chosen: string[], soldOut = ['MIE']) {
  const sent: any[] = [];
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.startsWith('/rest/v1/rpc/')) {
        sent.push(JSON.parse(String(init?.body)));
        return json({ message: 'berhenti di sini' }, 400);
      }
      if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Range': '0-0/0' } });
      const table = pathname.replace('/rest/v1/', '');
      if (table === '/auth/v1/user') return json({ id: USER });
      if (table === 'user_profiles') return json({ tenant_id: TENANT, display_name: 'Uji', is_active: true });
      if (table === 'branch_members') return json([{ branch_id: BRANCH, role: 'KASIR', is_active: true }]);
      if (table === 'branches') return json({ id: BRANCH, tenant_id: TENANT, is_active: true });
      if (table === 'restaurant_tables') return json({ id: TABLE, number: '5', status: 'READY', self_order_enabled: true, active_order_id: null });
      if (table === 'cashier_shifts') return json({ id: SHIFT, branch_id: BRANCH, status: 'OPEN' });
      if (table === 'menu_items') return json([{ id: MENU, name: 'Bakso', category: 'BAKSO', price: 15000, is_available: true, stock_count: null }]);
      if (table === 'condiment_groups') return json([{ id: GROUP, name: 'ISIAN', required: true, min_select: 1, max_select: 7, target_categories: ['BAKSO'] }]);
      if (table === 'condiment_options') return json(['MIE', 'BIHUN'].map((name) => ({ group_id: GROUP, name, price: 1000, is_available: !soldOut.includes(name) })));
      if (table === 'tenant_config' || table === 'branch_operational_config') return json({});
      return json([]);
    } },
  });
  const result = await handleOrderRequest('POST', { branchId: BRANCH, order: {
    source, type: 'DINE_IN', tableNumber: '5', customerName: 'Uji', shiftId: SHIFT, clientRequestId: OPTION,
    items: [{ menuId: MENU, menuName: 'Bakso', quantity: 1, price: 15000, selectedCondiments: chosen.length ? [{ groupName: 'ISIAN', options: chosen }] : [] }],
  } }, source === 'POS' ? `token-${Math.random()}` : '', admin);
  return { error: String((result.data as any)?.error || ''), sent };
}

test('self-order menolak topping habis, tetapi grup yang habis total tidak mengunci menu', async () => {
  const rejected = await placeOrder('SELF_ORDER', ['MIE', 'BIHUN']);
  assert.match(rejected.error, /MIE baru saja habis/);
  assert.equal(rejected.sent.length, 0);
  assert.match((await placeOrder('SELF_ORDER', [])).error, /ISIAN wajib dipilih/);
  assert.equal((await placeOrder('SELF_ORDER', ['BIHUN'])).sent.length, 1);
  assert.equal((await placeOrder('SELF_ORDER', [], ['MIE', 'BIHUN'])).sent.length, 1);
});

test('kasir tetap bisa menyimpan bill lama yang memuat topping habis, harga tidak berubah', async () => {
  const saved = await placeOrder('POS', ['MIE', 'BIHUN']);
  assert.equal(saved.sent.length, 1, saved.error);
  assert.match(JSON.stringify(saved.sent[0]), /"unit_price":17000/);
});

test('kuah ikut aturan yang sama: wajib selama ada yang tersisa', () => {
  const kuah = {
    id: 'k', name: 'Kuah', mode: 'PAKET', required: true, minSelect: 1, maxSelect: 1, isActive: true,
    options: ['ORIGINAL', 'MISDASEM'].map((name) => ({ id: name, name, price: 0, isAvailable: true })),
  } as CondimentGroup;
  const [satuHabis] = applyUnavailableOptions([kuah], ['ORIGINAL']);
  assert.equal(countUnavailableOptions([satuHabis]), 1);
  assert.equal(minimumChoices(satuHabis, true), 1);
  const [semuaHabis] = applyUnavailableOptions([kuah], ['ORIGINAL', 'MISDASEM']);
  assert.equal(minimumChoices(semuaHabis, true), 0);
});
