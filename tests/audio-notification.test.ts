import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampVolumePercent,
  getNotificationVolumePercent,
  normalizeSoundPreset,
  setNotificationVolume,
} from '../src/utils/audioNotification';

test('nama preset rusak tidak membuat chime hilang diam-diam', () => {
  // Kasus nyata: profile.soundCustomerOrder bisa null dari database lama.
  // Dulu playSelfOrderAlertSound melempar galat dan pesanan self-order masuk
  // tanpa bunyi, sementara tombol Test di Pengaturan tetap berbunyi.
  assert.equal(normalizeSoundPreset(null), 'Customer Order');
  assert.equal(normalizeSoundPreset(undefined), 'Customer Order');
  assert.equal(normalizeSoundPreset('   '), 'Customer Order');
  assert.equal(normalizeSoundPreset(42 as unknown as string), 'Customer Order');
  assert.equal(normalizeSoundPreset(null, 'High Alarm (Siren)'), 'High Alarm (Siren)');
  assert.equal(normalizeSoundPreset(' Warning Beep '), 'Warning Beep');
});

test('volume notifikasi dijepit 0–100 dan nilai kosong kembali ke 60', () => {
  assert.equal(clampVolumePercent(-5), 0);
  assert.equal(clampVolumePercent(0), 0);
  assert.equal(clampVolumePercent(140), 100);
  assert.equal(clampVolumePercent(62.6), 63);
  assert.equal(clampVolumePercent('abc'), 60);
  assert.equal(clampVolumePercent(null), 60);
  assert.equal(clampVolumePercent(undefined), 60);
  assert.equal(clampVolumePercent(''), 60);
});

test('setNotificationVolume menyimpan persen dan bisa dibaca kembali', () => {
  assert.equal(setNotificationVolume(35), 35);
  assert.equal(getNotificationVolumePercent(), 35);
  assert.equal(setNotificationVolume(999), 100);
  assert.equal(getNotificationVolumePercent(), 100);
  assert.equal(setNotificationVolume(null), 60);
  assert.equal(getNotificationVolumePercent(), 60);
});
