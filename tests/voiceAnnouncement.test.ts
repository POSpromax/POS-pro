import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { announceCustomerOrder, isVoiceApkOutdated, setNotificationVolume, speakAnnouncement } from '../src/utils/audioNotification';

const g = globalThis as unknown as { window?: unknown };
afterEach(() => { delete g.window; });
const apk = (PosNotify: Record<string, unknown>) => {
  g.window = { setTimeout: (fn: () => void) => { fn(); return 0; }, Capacitor: { Plugins: { PosNotify } } };
};

test('APK: suara robot lewat plugin native, bukan speechSynthesis', async () => {
  const calls: unknown[] = [];
  apk({ speak: async (o: unknown) => { calls.push(o); return { status: 'OK', alarmVolume: 80 }; } });
  setNotificationVolume(50);
  assert.equal(await speakAnnouncement('Pesanan masuk. Meja 5.'), 'OK');
  assert.deepEqual(calls, [{ text: 'Pesanan masuk. Meja 5.', repeat: 2, volume: 0.5 }]);
  assert.equal(isVoiceApkOutdated(), false);
});

test('APK: pesanan diucapkan sekali walau audio web masih terkunci', async () => {
  let spoken = 0;
  apk({ speak: async () => { spoken += 1; return { status: 'OK', alarmVolume: 80 }; } });
  const status = await new Promise((resolve) => announceCustomerOrder('Pesanan masuk. Meja 5.', 'Customer Order', true, resolve));
  assert.equal(status, 'OK');
  assert.equal(spoken, 1);
  announceCustomerOrder('Pesanan masuk. Meja 6.', 'Customer Order', false);
  assert.equal(spoken, 1, 'suara robot dimatikan: tidak bicara');
});

test('kegagalan suara dilaporkan, tidak diam-diam', async () => {
  apk({ speak: async () => ({ status: 'OK', alarmVolume: 0 }) });
  assert.equal(await speakAnnouncement('Tes'), 'ALARM_MUTED');
  apk({ speak: async () => ({ status: 'NO_ENGINE', alarmVolume: 0 }) });
  assert.equal(await speakAnnouncement('Tes'), 'NO_ENGINE');
  apk({ speak: async () => { throw new Error('x'); } });
  assert.equal(await speakAnnouncement('Tes'), 'FAILED');
  apk({ orderAlert: async () => ({}) });
  assert.equal(isVoiceApkOutdated(), true);
  assert.equal(await speakAnnouncement('Tes'), 'APK_OUTDATED');
});
