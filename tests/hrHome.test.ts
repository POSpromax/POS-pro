import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveHrBranchId } from '../src/server/hrHome';

const fakeAdmin = (tenantRow: any, branches: Record<string, any>, tenantError: any = null) => ({
  from(table: string) {
    const filters: Record<string, string> = {};
    const q: any = {
      select() { return q; },
      eq(col: string, val: string) { filters[col] = val; return q; },
      async maybeSingle() {
        if (table === 'tenants') return { data: tenantError ? null : tenantRow, error: tenantError };
        return { data: branches[filters.id] || null, error: null };
      },
    };
    return q;
  },
}) as any;

const T = 't1';
const HR = '00000000-0000-4000-a000-000000000010';
const OTHER = '00000000-0000-4000-a000-000000000020';

test('cabang HR tenant dipakai dari cabang mana pun', async () => {
  const admin = fakeAdmin({ hr_branch_id: HR }, { [HR]: { id: HR, tenant_id: T, is_active: true } });
  assert.equal(await resolveHrBranchId(admin, T, OTHER), HR);
});

test('tanpa migration 074 / belum diisi: kembali ke cabang saat ini', async () => {
  assert.equal(await resolveHrBranchId(fakeAdmin(null, {}, { code: '42703' }), T, OTHER), OTHER);
  assert.equal(await resolveHrBranchId(fakeAdmin({ hr_branch_id: null }, {}), T, OTHER), OTHER);
});

test('cabang HR milik tenant lain atau nonaktif ditolak', async () => {
  const foreign = fakeAdmin({ hr_branch_id: HR }, { [HR]: { id: HR, tenant_id: 'lain', is_active: true } });
  assert.equal(await resolveHrBranchId(foreign, T, OTHER), OTHER);
  const inactive = fakeAdmin({ hr_branch_id: HR }, { [HR]: { id: HR, tenant_id: T, is_active: false } });
  assert.equal(await resolveHrBranchId(inactive, T, OTHER), OTHER);
});
