import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createIncomingOrderTracker,
  incomingOrderQty,
  observeIncomingOrders,
  type IncomingOrderSnapshot,
} from '../src/utils/orderIncomingRules';

const BASELINE = Date.parse('2026-12-22T06:00:00.000Z');
const order = (overrides: Partial<IncomingOrderSnapshot> & { id: string }): IncomingOrderSnapshot => ({
  source: 'SELF_ORDER',
  status: 'NEW',
  createdAt: '2026-12-22T06:05:00.000Z',
  items: [{ quantity: 2 }],
  ...overrides,
});

test('order pelanggan baru setelah baseline → notifikasi sekali saja', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const row = order({ id: 'a' });
  const first = observeIncomingOrders([row], tracker);
  assert.deepEqual(first.customerOrders.map((o) => o.id), ['a']);
  const again = observeIncomingOrders([row], tracker);
  assert.equal(again.customerOrders.length, 0);
});

test('order lama sebelum login tidak memicu notifikasi saat muat awal', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const old = order({ id: 'old', createdAt: '2026-12-22T05:00:00.000Z' });
  const result = observeIncomingOrders([old], tracker);
  assert.equal(result.customerOrders.length, 0);
  assert.equal(tracker.knownQty.get('old'), 2);
});

test('order lama yang bertambah item tetap memicu notifikasi', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const old = order({ id: 'old', createdAt: '2026-12-22T05:00:00.000Z', items: [{ quantity: 2 }] });
  observeIncomingOrders([old], tracker);
  const grown = { ...old, items: [{ quantity: 2 }, { quantity: 1 }] };
  const result = observeIncomingOrders([grown], tracker);
  assert.deepEqual(result.customerOrders.map((o) => o.id), ['old']);
});

test('tambahan item pada order pelanggan yang sudah dikenal memicu notifikasi satu kali', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const row = order({ id: 'b', items: [{ quantity: 1 }] });
  observeIncomingOrders([row], tracker);
  assert.equal(observeIncomingOrders([row], tracker).customerOrders.length, 0);
  const grown = { ...row, items: [{ quantity: 1 }, { quantity: 2 }] };
  const result = observeIncomingOrders([grown], tracker);
  assert.deepEqual(result.customerOrders.map((o) => o.id), ['b']);
  assert.equal(observeIncomingOrders([grown], tracker).customerOrders.length, 0);
});

test('respons lama (qty lebih kecil) tidak menurunkan known & tidak memicu notifikasi ganda', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const fresh = order({ id: 'c', items: [{ quantity: 4 }] });
  observeIncomingOrders([fresh], tracker);
  const stale = { ...fresh, items: [{ quantity: 2 }] };
  assert.equal(observeIncomingOrders([stale], tracker).customerOrders.length, 0);
  assert.equal(tracker.knownQty.get('c'), 4);
  // Data benar datang lagi: qty 4 sudah diberitahukan → tidak dobel.
  assert.equal(observeIncomingOrders([fresh], tracker).customerOrders.length, 0);
  // Naik lagi ke 5 → satu notifikasi.
  const grown = { ...fresh, items: [{ quantity: 5 }] };
  assert.deepEqual(observeIncomingOrders([grown], tracker).customerOrders.map((o) => o.id), ['c']);
});

test('order POS/non-pelanggan tidak pernah masuk daftar auto-print pelanggan', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const pos = order({ id: 'pos', source: 'POS' });
  const result = observeIncomingOrders([pos], tracker);
  assert.equal(result.customerOrders.length, 0);
  assert.deepEqual(result.otherNewOrders.map((o) => o.id), ['pos']);
  // Setelah diketahui, tidak bunyi lagi.
  assert.equal(observeIncomingOrders([pos], tracker).otherNewOrders.length, 0);
});

test('merchant online diperlakukan sebagai pesanan pelanggan', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const merchant = order({ id: 'm', source: 'MERCHANT_API' });
  assert.deepEqual(observeIncomingOrders([merchant], tracker).customerOrders.map((o) => o.id), ['m']);
});

test('order CANCELLED diabaikan; order tanpa item tidak memicu notifikasi', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const cancelled = order({ id: 'x', status: 'CANCELLED' });
  const empty = order({ id: 'e', items: [] });
  const result = observeIncomingOrders([cancelled, empty], tracker);
  assert.equal(result.customerOrders.length, 0);
  assert.equal(incomingOrderQty(empty), 0);
});

test('order baru yang masuk saat muat awal (setelah baseline) tetap terdeteksi', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const before = order({ id: 'pre', createdAt: '2026-12-22T05:59:00.000Z' });
  const duringLoad = order({ id: 'new', createdAt: '2026-12-22T06:00:01.000Z' });
  const result = observeIncomingOrders([before, duringLoad], tracker);
  assert.deepEqual(result.customerOrders.map((o) => o.id), ['new']);
});

test('effect remount / pindah tab tidak menghilangkan state notifikasi', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const row = order({ id: 'r' });
  observeIncomingOrders([row], tracker); // terdeteksi di POS
  // "Remount" memakai tracker yang sama: data sama tidak memicu notifikasi lagi.
  assert.equal(observeIncomingOrders([row], tracker).customerOrders.length, 0);
  // Order berikutnya tetap terdeteksi setelah remount.
  const next = order({ id: 'r2', createdAt: '2026-12-22T06:10:00.000Z' });
  assert.deepEqual(observeIncomingOrders([next], tracker).customerOrders.map((o) => o.id), ['r2']);
});

const items = (...ids: string[]) => ids.map((id) => ({ id, quantity: 1 }));

test('kasir menambah item lalu bayar (semua baris ditulis ulang) → tiket dapur tidak tercetak lagi', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  observeIncomingOrders([order({ id: 'k', items: items('a', 'b') })], tracker);
  const edited = order({ id: 'k', items: items('c', 'd', 'e'), paymentStatus: 'UNPAID' });
  assert.equal(observeIncomingOrders([edited], tracker).customerOrders.length, 0);
  const paid = { ...edited, paymentStatus: 'PAID' };
  assert.equal(observeIncomingOrders([paid], tracker).customerOrders.length, 0);
});

test('pelanggan menambah dari HP → hanya item tambahan, sekali saja', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  assert.equal(observeIncomingOrders([order({ id: 'p', items: items('a', 'b') })], tracker).addedItemIds.size, 0);
  const grown = order({ id: 'p', items: items('a', 'b', 'c') });
  const result = observeIncomingOrders([grown], tracker);
  assert.deepEqual(result.customerOrders.map((o) => o.id), ['p']);
  assert.deepEqual([...result.addedItemIds.get('p')!], ['c']);
  assert.equal(observeIncomingOrders([grown], tracker).customerOrders.length, 0);
});

test('tambahan pelanggan tetap terdeteksi walau kasir sempat mengurangi item', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  observeIncomingOrders([order({ id: 'q', items: items('a', 'b', 'c') })], tracker);
  observeIncomingOrders([order({ id: 'q', items: items('d', 'e') })], tracker);
  const result = observeIncomingOrders([order({ id: 'q', items: items('d', 'e', 'f') })], tracker);
  assert.deepEqual([...result.addedItemIds.get('q')!], ['f']);
});

test('self-order lunas tidak mencetak; merchant lunas tetap mencetak', () => {
  const tracker = createIncomingOrderTracker(BASELINE);
  const rows = [
    order({ id: 's', paymentStatus: 'PAID', items: items('a') }),
    order({ id: 'm', source: 'MERCHANT_API', paymentStatus: 'PAID', items: items('b') }),
  ];
  assert.deepEqual(observeIncomingOrders(rows, tracker).customerOrders.map((o) => o.id), ['m']);
});
