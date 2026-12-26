import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOpenSession, computeMinutesLate } from '../src/server/attendanceSession';
import { handleAttendanceRequest } from '../src/server/attendanceManagement';

const HOUR = 3600_000;
const TENANT = '10000000-0000-4000-a000-000000000001';
const BRANCH = '10000000-0000-4000-a000-000000000010';
const USER = '10000000-0000-4000-a000-000000000100';
const uuid = () => crypto.randomUUID();

/** Database in-memory seperlunya: filter, urut, range, unik, dan gangguan buatan. */
function fakeDb(seed: Record<string, any[]> = {}) {
  const tables: Record<string, any[]> = {
    user_profiles: [{ user_id: USER, tenant_id: TENANT, display_name: 'Budi', is_active: true }],
    branch_members: [{ user_id: USER, branch_id: BRANCH, role: 'KASIR', is_active: true }],
    branches: [{ id: BRANCH, tenant_id: TENANT, name: 'Outlet', timezone: 'Asia/Jakarta', is_active: true }],
    tenants: [{ id: TENANT, hr_branch_id: BRANCH }],
    attendance_events: [],
    attendance_sessions: [],
    ...seed,
  };
  const failures: Array<{ table: string; op: string; code: string }> = [];
  const from = (table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    let op = 'select'; let body: any = null; let order: { col: string; asc: boolean } | null = null;
    let max = Infinity; let offset = 0;
    const run = () => {
      const failure = failures.findIndex((item) => item.table === table && item.op === op);
      if (failure >= 0) return { data: null, error: { code: failures.splice(failure, 1)[0].code } };
      const store = (tables[table] ||= []);
      if (op === 'insert') {
        const row = { id: uuid(), session_id: null, ...body };
        if (table === 'attendance_events') {
          row.occurred_at ||= new Date().toISOString();
          if (store.some((item) => item.request_id === row.request_id)) return { data: null, error: { code: '23505' } };
        }
        if (table === 'attendance_sessions' && row.status === 'OPEN'
          && store.some((item) => item.user_id === row.user_id && item.status === 'OPEN')) return { data: null, error: { code: '23505' } };
        store.push(row);
        return { data: [row], error: null };
      }
      let rows = store.filter((row) => filters.every((filter) => filter(row)));
      if (op === 'update') rows.forEach((row) => Object.assign(row, body));
      if (op === 'delete') tables[table] = store.filter((row) => !rows.includes(row));
      if (order) rows = [...rows].sort((a, b) => (a[order!.col] < b[order!.col] ? -1 : 1) * (order!.asc ? 1 : -1));
      return { data: rows.slice(offset, offset + Math.min(max, 1000)), error: null };
    };
    const q: any = {
      select: () => q,
      insert: (row: any) => { op = 'insert'; body = row; return q; },
      update: (row: any) => { op = 'update'; body = row; return q; },
      delete: () => { op = 'delete'; return q; },
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return q; },
      is: (c: string, v: any) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return q; },
      gte: (c: string, v: any) => { filters.push((r) => r[c] >= v); return q; },
      gt: (c: string, v: any) => { filters.push((r) => r[c] > v); return q; },
      lte: (c: string, v: any) => { filters.push((r) => r[c] <= v); return q; },
      order: (col: string, o?: any) => { order ||= { col, asc: o?.ascending !== false }; return q; },
      limit: (n: number) => { max = n; return q; },
      range: (a: number, b: number) => { offset = a; max = b - a + 1; return q; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] || null, error: r.error }; },
      single: async () => { const r = run(); return { data: r.data?.[0] || null, error: r.error }; },
      then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
    };
    return q;
  };
  const admin: any = { from, auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) } };
  return { admin, tables, failures };
}

/** Clock-in `hoursAgo` jam lalu lengkap dengan sesi OPEN-nya. */
function openShift(hoursAgo: number) {
  const at = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  const eventId = uuid(); const sessionId = uuid();
  return fakeDb({
    attendance_events: [{ id: eventId, tenant_id: TENANT, branch_id: BRANCH, user_id: USER, event_type: 'CLOCK_IN', occurred_at: at, session_id: sessionId, request_id: uuid() }],
    attendance_sessions: [{ id: sessionId, tenant_id: TENANT, user_id: USER, clock_in_event_id: eventId, clock_in_at: at, branch_in: BRANCH, status: 'OPEN', work_date: '2000-01-01' }],
  });
}
const post = (db: ReturnType<typeof fakeDb>, type: 'CLOCK_IN' | 'CLOCK_OUT', requestId: string = uuid()) => (
  handleAttendanceRequest('POST', { branchId: BRANCH, type, requestId }, uuid(), db.admin)
);
const context = async (db: ReturnType<typeof fakeDb>) => {
  const result = await handleAttendanceRequest('GET', { branchId: BRANCH, context: '1' }, uuid(), db.admin);
  return (result.data as any).context;
};

test('shift 12-13 jam masih aktif; 23 jam basi; 16 jam lintas hari bisa mulai baru', () => {
  const now = Date.parse('2026-12-26T02:00:00Z'); // 09:00 WIB
  const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
  assert.equal(classifyOpenSession(ago(12.5), 'Asia/Jakarta', now), 'ACTIVE');
  assert.equal(classifyOpenSession(ago(13.5), 'Asia/Jakarta', now), 'ACTIVE');
  assert.equal(classifyOpenSession(ago(16), 'Asia/Jakarta', now), 'OVERDUE');
  assert.equal(classifyOpenSession(ago(23), 'Asia/Jakarta', now), 'STALE');
});

test('telat memakai toleransi terbesar dan mengerti shift lewat tengah malam', () => {
  const at = '2026-12-26T02:20:00Z'; // 09:20 WIB
  assert.equal(computeMinutesLate(at, 'Asia/Jakarta', { starts_at: '09:00:00', grace_minutes: 5 }, 15), 5);
  assert.equal(computeMinutesLate('2026-12-26T17:10:00Z', 'Asia/Jakarta', { starts_at: '23:50', spans_midnight: true }, 0), 20);
  assert.equal(computeMinutesLate(at, 'Asia/Jakarta', null, 0), 0);
});

test('clock-out setelah 12,5 jam menutup sesi yang sama tanpa sesi ganda', async () => {
  const db = openShift(12.5);
  assert.equal((await post(db, 'CLOCK_OUT')).status, 201);
  assert.equal(db.tables.attendance_sessions.length, 1);
  assert.equal(db.tables.attendance_sessions[0].status, 'CLOSED');
  assert.ok(db.tables.attendance_sessions[0].clock_out_at);
});

test('lupa clock-out kemarin: layar menawarkan clock-in dan clock-in berhasil', async () => {
  const db = openShift(23);
  const ctx = await context(db);
  assert.equal(ctx.openSession, null);
  assert.ok(ctx.staleSession);
  assert.equal((await post(db, 'CLOCK_IN')).status, 201);
  assert.deepEqual(db.tables.attendance_sessions.map((row) => row.status), ['AUTO_CLOSED', 'OPEN']);
});

test('clock-out untuk sesi 23 jam ditolak, tidak menjadi sesi 23 jam', async () => {
  const db = openShift(23);
  assert.equal((await post(db, 'CLOCK_OUT')).status, 409);
  assert.equal(db.tables.attendance_events.length, 1);
  assert.equal(db.tables.attendance_sessions.length, 1);
  assert.equal(db.tables.attendance_sessions[0].status, 'AUTO_CLOSED');
});

test('kirim ulang dengan requestId sama mengembalikan absen yang sama', async () => {
  const db = fakeDb(); const requestId = uuid();
  const first = await post(db, 'CLOCK_IN', requestId);
  const again = await post(db, 'CLOCK_IN', requestId);
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal((again.data as any).id, (first.data as any).id);
  assert.equal(db.tables.attendance_events.length, 1);
});

test('sesi gagal disimpan: event dibatalkan dan percobaan berikutnya berhasil', async () => {
  const db = fakeDb(); const requestId = uuid();
  db.failures.push({ table: 'attendance_sessions', op: 'insert', code: '57014' });
  assert.equal((await post(db, 'CLOCK_IN', requestId)).status, 503);
  assert.equal(db.tables.attendance_events.length, 0);
  assert.equal((await post(db, 'CLOCK_IN', requestId)).status, 201);
});

test('clock-out gagal disimpan tidak meninggalkan event yatim', async () => {
  const db = openShift(8);
  db.failures.push({ table: 'attendance_sessions', op: 'update', code: '57014' });
  assert.equal((await post(db, 'CLOCK_OUT')).status, 503);
  assert.equal(db.tables.attendance_events.length, 1);
  assert.equal(db.tables.attendance_sessions[0].status, 'OPEN');
});

test('gangguan database sesaat dijawab 503, bukan memakai aturan absen lama', async () => {
  const db = openShift(8);
  db.failures.push({ table: 'attendance_sessions', op: 'select', code: '57014' });
  assert.equal((await post(db, 'CLOCK_IN')).status, 503);
  assert.equal(db.tables.attendance_events.length, 1);
});

test('riwayat > 1000 baris diambil per halaman, tidak terpotong', async () => {
  const db = fakeDb({
    attendance_events: Array.from({ length: 2300 }, (_, index) => ({
      id: uuid(), tenant_id: TENANT, branch_id: BRANCH, user_id: USER, event_type: 'CLOCK_IN',
      occurred_at: new Date(Date.UTC(2026, 10, 1) + index * 60_000).toISOString(),
    })),
  });
  const result = await handleAttendanceRequest('GET', {
    branchId: BRANCH, scope: 'ALL', from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z',
  }, uuid(), db.admin);
  const records = (result.data as any).records;
  assert.equal(records.length, 2300);
  assert.equal(new Set(records.map((row: any) => row.id)).size, 2300);
});
