import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Dijaga di sini: build produksi tanpa VITE_SUPABASE_* dulu jatuh DIAM-DIAM ke
// mode demo -- PIN tertanam (OWNER 123456) dan isSessionValidated bernilai benar
// tanpa autentikasi -- dengan satu-satunya tanda berupa lencana kecil berubah
// warna. Terminal kasir harus gagal TERTUTUP.
//
// runtimeEnv.ts memakai import.meta.env (khas Vite) sehingga tidak bisa diimpor
// di sini; yang diperiksa adalah sumbernya.

test('mode demo hanya diizinkan di luar build produksi', () => {
  const src = readFileSync('src/lib/runtimeEnv.ts', 'utf8');
  assert.match(src, /export const demoModeAllowed = !import\.meta\.env\.PROD/,
    'demoModeAllowed harus terikat pada PROD, bukan tanda lain yang bisa diakali');
  assert.match(src, /export const supabaseMisconfigured = !cloudReadiness\.supabase && !demoModeAllowed/,
    'salah konfigurasi = tanpa Supabase DAN bukan mode pengembangan');
});

test('titik masuk menolak merender aplikasi saat salah konfigurasi', () => {
  const src = readFileSync('src/main.tsx', 'utf8');
  assert.match(src, /if \(supabaseMisconfigured\)/,
    'main.tsx harus memeriksa supabaseMisconfigured sebelum merender');
  const gate = src.indexOf('if (supabaseMisconfigured)');
  const app = src.indexOf('<App />');
  assert.ok(gate > 0 && app > 0 && gate < app,
    'penjagaan harus mendahului perenderan App, bukan sesudahnya');
});

test('data demo tidak disemai pada build produksi yang ditolak', () => {
  const src = readFileSync('src/App.tsx', 'utf8');
  assert.match(src, /!cloudReadiness\.supabase && demoModeAllowed/,
    'penyemaian DBStorage.initDefaults harus juga menuntut demoModeAllowed; '
    + 'impor App tetap menjalankan kode tingkat modul meski App tidak dirender');
});

test('PIN demo tetap hanya untuk pengembangan, tidak terhapus diam-diam', () => {
  const src = readFileSync('src/data/initialData.ts', 'utf8');
  assert.match(src, /pin: '123456'/,
    'tes ini mengasumsikan PIN demo masih ada; bila dihapus, tinjau ulang penjagaan di atas');
});
