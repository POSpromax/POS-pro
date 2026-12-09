import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Dijaga di sini: penutupan shift dulu menyimpan expected_cash dan
// variance_amount apa adanya dari payload klien. Artinya angka selisih --
// satu-satunya hal yang ingin dihasilkan oleh penutupan shift -- dipasok oleh
// orang yang sedang diaudit, dan klien kemudian lebih memilih nilai tersimpan
// itu (shift.expectedCash ?? hitung) sehingga manipulasinya menetap.

const server = () => readFileSync('src/server/shiftManagement.ts', 'utf8');

test('server menghitung sendiri kas yang diharapkan saat penutupan', () => {
  const src = server();
  assert.match(src, /const metrics = await aggregateShiftMetrics\(target\.data\.id, branchId, admin\)/,
    'CLOSE harus memanggil aggregateShiftMetrics, bukan memercayai klien');
  assert.match(src, /const expectedCash = openingCash \+ metrics\.cashSales \+ metrics\.totalIncome - metrics\.totalExpense/,
    'rumus kas diharapkan harus diturunkan dari data server');
});

test('angka turunan tidak lagi diterima dari klien', () => {
  const src = server();
  assert.doesNotMatch(src, /updateData\.expected_cash = Math\.floor\(Number\(payload\.expectedCash\)\)/,
    'expected_cash tidak boleh berasal dari payload');
  assert.doesNotMatch(src, /updateData\.variance_amount = Math\.floor\(Number\(payload\.varianceAmount\)\)/,
    'variance_amount tidak boleh berasal dari payload');
});

test('selisih diturunkan dari kas diharapkan hasil hitungan server', () => {
  const src = server();
  assert.match(src, /updateData\.variance_amount = actualCash - expectedCash/,
    'selisih harus dihitung, bukan diterima');
});

test('hitungan fisik kasir tetap diterima dari klien, dengan penjagaan', () => {
  const src = server();
  assert.match(src, /Number\.isFinite\(rawActual\) && rawActual >= 0/,
    'actualCash sah dari klien (uang fisik) tetapi harus divalidasi');
  assert.match(src, /updateData\.actual_cash = actualCash/,
    'actualCash tetap disimpan apa adanya setelah validasi');
});

test('klien menampilkan angka server, bukan hitungan lokalnya', () => {
  const src = readFileSync('src/App.tsx', 'utf8');
  assert.match(src, /expectedCash: serverClose\?\.expectedCash \?\? expectedCash/,
    'objek shift tertutup harus memakai angka server bila tersedia');
  assert.match(src, /varianceAmount: serverClose\?\.varianceAmount/,
    'selisih yang ditampilkan & dicetak harus angka server');
});
