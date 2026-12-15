import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHrNotificationDeviceRequest, hashDeviceToken } from '../src/server/hrNotifications';

const noAdmin = {} as never;

test('hash token perangkat = SHA-256 heksadesimal', async () => {
  assert.equal(await hashDeviceToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('daftar perangkat tanpa sesi ditolak', async () => {
  const result = await handleHrNotificationDeviceRequest('POST', { deviceId: 'abcdefgh1234' }, { accessToken: '', deviceToken: '' }, noAdmin);
  assert.equal(result.status, 401);
});

test('kotak masuk dengan token berbentuk salah ditolak tanpa menyentuh database', async () => {
  for (const deviceToken of ['', 'xyz', 'A'.repeat(64)]) {
    const result = await handleHrNotificationDeviceRequest('GET', {}, { accessToken: '', deviceToken }, noAdmin);
    assert.equal(result.status, 401);
  }
});

test('kursor diteruskan apa adanya (presisi mikrodetik)', async () => {
  const token = 'a'.repeat(64);
  const tokenHash = await hashDeviceToken(token);
  let seenAfter = '';
  const chain = (table: string) => {
    const filters: Record<string, unknown> = {};
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters[column] = value; return builder; },
      is: () => builder,
      gt: (_column: string, value: string) => { seenAfter = value; return builder; },
      order: () => builder,
      limit: async () => ({ data: [{ id: 'n1', kind: 'LEAVE_REQUEST', title: 'Izin', body: 'x', created_at: '2026-12-15T09:22:56.123456+00:00' }], error: null }),
      update: () => builder,
      maybeSingle: async () => {
        if (table === 'hr_notification_devices') return { data: filters.token_hash === tokenHash ? { id: 'd1', user_id: 'u1', last_seen_at: new Date().toISOString() } : null, error: null };
        return { data: { is_active: true }, error: null };
      },
    };
    return builder;
  };
  const admin = { from: chain } as never;
  const cursor = new Date(Date.now() - 60_000).toISOString().replace('Z', '123+00:00');
  const result = await handleHrNotificationDeviceRequest('GET', { after: cursor }, { accessToken: '', deviceToken: token }, admin);
  assert.equal(result.status, 200);
  assert.equal(seenAfter, cursor);
  assert.equal((result.data as { items: unknown[] }).items.length, 1);
});
