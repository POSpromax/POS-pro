import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pinAttemptBlockedFor,
  recordPinFailure,
  clearPinFailures,
} from '../src/server/pinRateLimit';

const BRANCH = '11111111-1111-1111-1111-111111111111';
const OTHER_BRANCH = '22222222-2222-2222-2222-222222222222';

test('percobaan di bawah ambang tidak memblokir', () => {
  const ip = '203.0.113.10';
  clearPinFailures(ip, BRANCH);
  for (let i = 0; i < 9; i++) recordPinFailure(ip, BRANCH);
  assert.equal(pinAttemptBlockedFor(ip, BRANCH), 0, 'sembilan kegagalan belum boleh memblokir');
});

test('ambang ke-10 memblokir, dan sisa waktunya dilaporkan', () => {
  const ip = '203.0.113.11';
  clearPinFailures(ip, BRANCH);
  for (let i = 0; i < 10; i++) recordPinFailure(ip, BRANCH);
  const sisa = pinAttemptBlockedFor(ip, BRANCH);
  assert.ok(sisa > 0, 'harus terblokir setelah 10 kegagalan');
  assert.ok(sisa <= 300, `sisa blokir harus <= 300 detik, dapat ${sisa}`);
});

test('login berhasil membersihkan penghitung: kasir sah tidak pernah terkunci', () => {
  const ip = '203.0.113.12';
  clearPinFailures(ip, BRANCH);
  // Kasir salah ketik berkali-kali, lalu berhasil.
  for (let i = 0; i < 9; i++) recordPinFailure(ip, BRANCH);
  clearPinFailures(ip, BRANCH);
  // Setelah berhasil, jatah penuh kembali tersedia.
  for (let i = 0; i < 9; i++) recordPinFailure(ip, BRANCH);
  assert.equal(pinAttemptBlockedFor(ip, BRANCH), 0, 'penghitung harus kembali nol setelah login berhasil');
});

test('blokir satu cabang tidak menular ke cabang lain pada IP yang sama', () => {
  const ip = '203.0.113.13';
  clearPinFailures(ip, BRANCH);
  clearPinFailures(ip, OTHER_BRANCH);
  for (let i = 0; i < 10; i++) recordPinFailure(ip, BRANCH);
  assert.ok(pinAttemptBlockedFor(ip, BRANCH) > 0, 'cabang yang diserang harus terblokir');
  assert.equal(pinAttemptBlockedFor(ip, OTHER_BRANCH), 0, 'cabang lain harus tetap bisa melayani');
});

test('IP berbeda dihitung terpisah', () => {
  const a = '203.0.113.14';
  const b = '203.0.113.15';
  clearPinFailures(a, BRANCH);
  clearPinFailures(b, BRANCH);
  for (let i = 0; i < 10; i++) recordPinFailure(a, BRANCH);
  assert.ok(pinAttemptBlockedFor(a, BRANCH) > 0);
  assert.equal(pinAttemptBlockedFor(b, BRANCH), 0, 'outlet lain tidak boleh ikut terblokir');
});
