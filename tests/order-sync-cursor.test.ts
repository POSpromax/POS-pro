import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { INCREMENTAL_ORDER_SYNC_LIMIT } from '../src/shared/orderSync';

// Bug yang dijaga di sini: server mengembalikan N order TERBARU, lalu klien
// memajukan kursornya ke updatedAt TERTINGGI. Bila hasilnya terpotong tanpa
// disadari, kursor melompati order yang tidak terkirim -- dan yang terlewat
// justru yang TERLAMA, yaitu bill yang masih terbuka. Perlindungannya hanya
// bekerja selama kedua sisi memakai angka yang SAMA.

test('server memakai konstanta bersama sebagai batas, bukan angka tertulis', () => {
  const src = readFileSync('src/server/orderManagement.ts', 'utf8');
  assert.match(src, /\.limit\(INCREMENTAL_ORDER_SYNC_LIMIT\)/,
    'kueri inkremental harus memakai konstanta bersama');
  assert.doesNotMatch(src, /\.limit\(200\)/,
    'batas inkremental tidak boleh ditulis sebagai angka lepas');
});

test('klien mendeteksi halaman penuh dengan konstanta yang sama', () => {
  const src = readFileSync('src/App.tsx', 'utf8');
  assert.match(src, /changed\.length >= INCREMENTAL_ORDER_SYNC_LIMIT/,
    'klien harus membandingkan jumlah hasil dengan konstanta bersama');
  assert.match(src, /INCREMENTAL_ORDER_SYNC_LIMIT\) \{ refresh\(\); return; \}/,
    'hasil terpotong harus jatuh ke muat ulang penuh, bukan memajukan kursor');
});

test('penjagaan berjalan SEBELUM kursor dimajukan', () => {
  const src = readFileSync('src/App.tsx', 'utf8');
  const guard = src.indexOf('changed.length >= INCREMENTAL_ORDER_SYNC_LIMIT');
  const advance = src.indexOf('advanceCursor(changed);');
  assert.ok(guard > 0 && advance > 0, 'kedua baris harus ada');
  assert.ok(guard < advance,
    'penjagaan harus mendahului advanceCursor; bila terbalik, kursor sudah terlanjur melompat');
});

test('batasnya masuk akal: cukup besar untuk hemat egress, cukup kecil untuk aman', () => {
  assert.ok(Number.isInteger(INCREMENTAL_ORDER_SYNC_LIMIT));
  assert.ok(INCREMENTAL_ORDER_SYNC_LIMIT >= 50 && INCREMENTAL_ORDER_SYNC_LIMIT <= 1000,
    `batas ${INCREMENTAL_ORDER_SYNC_LIMIT} di luar rentang wajar`);
});
