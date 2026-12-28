import assert from 'node:assert/strict';
import test from 'node:test';
import type { Order, OrderItem } from '../src/types/pos';
import { applyKitchenProgress, applyOrderSnapshot, isFailureNotice, resolveBillSync, upsertOrder } from '../src/utils/orderSync';
import { jakartaDateKey } from '../src/utils/jakartaDate';

const item = (id: string, menuId: string, quantity = 1, extra: Partial<OrderItem> = {}): OrderItem =>
  ({ id, menuId, menuName: menuId, price: 10000, quantity, category: 'BAKSO', ...extra }) as OrderItem;
const order = (id: string, items: OrderItem[], extra: Partial<Order> = {}): Order => ({
  id, items, status: 'NEW', paymentStatus: 'UNPAID', branchId: 'b', createdAt: '2026-12-28T10:00:00Z', updatedAt: '2026-12-28T10:00:00Z', ...extra,
}) as Order;

test('tambahan tamu digabung tanpa membuang ubahan kasir', () => {
  const base = order('o', [item('1', 'bakso')]);
  const latest = order('o', [item('1', 'bakso'), item('2', 'esteh', 2)]);
  const cart = [item('1', 'bakso'), item('cart-1', 'kerupuk')];
  const sync = resolveBillSync(base, cart, true, latest);
  assert.equal(sync.kind, 'MERGE');
  assert.deepEqual(sync.kind === 'MERGE' && sync.added.map((entry) => entry.id), ['2']);
  assert.equal(resolveBillSync(base, base.items, false, latest).kind, 'RELOAD');
});

test('simpanan sendiri tidak dianggap bentrok, ubahan dua perangkat dianggap bentrok', () => {
  const base = order('o', [item('1', 'bakso')]);
  const cart = [item('1', 'bakso'), item('cart-1', 'kerupuk')];
  assert.equal(resolveBillSync(base, cart, true, order('o', [item('9', 'bakso'), item('8', 'kerupuk')])).kind, 'REBASE');
  assert.equal(resolveBillSync(base, cart, true, order('o', [item('9', 'bakso', 3)])).kind, 'CONFLICT');
  assert.equal(resolveBillSync(base, cart, true, order('o', [item('1', 'bakso', 1, { status: 'DONE' })])).kind, 'NONE');
  assert.equal(resolveBillSync(base, cart, true, order('o', [item('9', 'bakso', 3)], { paymentStatus: 'PAID' })).kind, 'RELOAD');
});

test('jawaban lambat tidak memundurkan pesanan dan tidak menghapus yang baru masuk', () => {
  const paid = order('a', [], { paymentStatus: 'PAID', updatedAt: '2026-12-28T10:05:00Z' });
  const stale = order('a', []);
  assert.equal(upsertOrder([paid], stale)[0].paymentStatus, 'PAID');
  const fresh = order('b', [], { updatedAt: '2026-12-28T10:06:00Z' });
  const merged = applyOrderSnapshot([paid, fresh, order('old', [])], [stale]);
  assert.deepEqual(merged.map((entry) => entry.id), ['b', 'a']);
  assert.equal(merged[1].paymentStatus, 'PAID');
  assert.deepEqual(applyOrderSnapshot([paid], []), []);
});

test('satu stasiun selesai tidak menutup pesanan stasiun lain', () => {
  const cooking = order('o', [item('f', 'bakso', 1, { status: 'PREPARING' }), item('d', 'esteh', 1, { status: 'PENDING' })], { status: 'COOKING' });
  const foodDone = applyKitchenProgress(cooking, 'COMPLETED', ['f']);
  assert.equal(foodDone.status, 'COOKING');
  assert.deepEqual(foodDone.items.map((entry) => entry.status), ['DONE', 'PENDING']);
  const allDone = applyKitchenProgress(foodDone, 'COMPLETED', ['d']);
  assert.equal(allDone.status, 'COMPLETED');
  const reopened = applyKitchenProgress(allDone, 'COOKING', ['d']);
  assert.deepEqual(reopened.items.map((entry) => entry.status), ['DONE', 'PREPARING']);
});

test('judul gagal dikenali dan tanggal mengikuti WIB', () => {
  ['Pembayaran Gagal', 'Order Belum Disimpan', 'Isi Pesanan Berubah'].forEach((title) => assert.ok(isFailureNotice(title), title));
  ['Shift Ditutup', 'Pesanan Disimpan', 'Lunas · Kembalian Rp 5.000'].forEach((title) => assert.ok(!isFailureNotice(title), title));
  assert.equal(jakartaDateKey('2026-12-27T22:30:00Z'), '2026-12-28');
});
