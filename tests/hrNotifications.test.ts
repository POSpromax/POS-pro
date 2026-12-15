import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateRangeId, notifyApprovers, resolveApproverIds } from '../src/server/hrNotifications';

const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';

/** Stub minimal klien Supabase: cukup untuk from().select().eq().in()… dan insert(). */
function fakeAdmin(tables: Record<string, any[]>, inserted: any[] = [], insertError: any = null) {
  return {
    from(table: string) {
      let rows = [...(tables[table] || [])];
      const chain: any = {
        select: () => chain,
        eq: (column: string, value: unknown) => { rows = rows.filter((row) => row[column] === value); return chain; },
        in: (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return chain; },
        insert: async (payload: any[]) => { if (!insertError) inserted.push(...payload); return { error: insertError }; },
        then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null }),
      };
      return chain;
    },
  } as any;
}

const tables = {
  branches: [{ id: BRANCH_A, tenant_id: 't1' }, { id: BRANCH_B, tenant_id: 't1' }],
  branch_members: [
    { user_id: 'owner', branch_id: BRANCH_B, role: 'OWNER', is_active: true },
    { user_id: 'manager-a', branch_id: BRANCH_A, role: 'MANAGER', is_active: true },
    { user_id: 'manager-b', branch_id: BRANCH_B, role: 'MANAGER', is_active: true },
    { user_id: 'kasir-a', branch_id: BRANCH_A, role: 'KASIR', is_active: true },
    { user_id: 'old-admin', branch_id: BRANCH_A, role: 'ADMIN', is_active: false },
  ],
};

test('penyetuju = owner & manajemen semua cabang (gabungan), tanpa pemohon/nonaktif/kasir', async () => {
  const ids = await resolveApproverIds(fakeAdmin(tables), 't1', BRANCH_A, 'manager-a');
  assert.deepEqual(ids.sort(), ['manager-b', 'owner']);
  const forStaff = await resolveApproverIds(fakeAdmin(tables), 't1', BRANCH_A, 'kasir-a');
  assert.deepEqual(forStaff.sort(), ['manager-a', 'manager-b', 'owner']);
});

test('notifyApprovers menulis satu baris per penyetuju', async () => {
  const inserted: any[] = [];
  const count = await notifyApprovers(fakeAdmin(tables, inserted), {
    tenantId: 't1', branchId: BRANCH_A, actorUserId: 'kasir-a', kind: 'KASBON_REQUEST',
    title: 'Kasbon Rp 100.000 · Ani', body: 'BGR-01', refTable: 'staff_advances', refId: 'x',
  });
  assert.equal(count, 3);
  assert.deepEqual(inserted.map((row) => row.recipient_user_id).sort(), ['manager-a', 'manager-b', 'owner']);
  assert.ok(inserted.every((row) => row.kind === 'KASBON_REQUEST' && row.actor_user_id === 'kasir-a'));
});

test('gagal menulis notifikasi tidak melempar galat (pengajuan tetap sukses)', async () => {
  const count = await notifyApprovers(fakeAdmin(tables, [], { code: '42P01', message: 'missing' }), {
    tenantId: 't1', branchId: BRANCH_A, actorUserId: 'kasir-a', kind: 'LEAVE_REQUEST',
    title: 'Izin', body: '', refTable: 'leave_requests', refId: 'x',
  });
  assert.equal(count, 0);
});

test('rentang tanggal izin dalam format Indonesia', () => {
  assert.equal(dateRangeId('2026-12-15', '2026-12-15'), dateRangeId('2026-12-15', null));
  assert.match(dateRangeId('2026-12-15', '2026-12-17'), /15.*–.*17/);
});
