import assert from 'node:assert/strict';
import test from 'node:test';
import type { Order } from '../src/types/pos';
import { selectCashierShiftOrders, selectKitchenDisplayOrders, shiftOfRecord, sortOrdersLatestActivity } from '../src/utils/orderQueue';

const NOW = 'shift-sekarang', OLD = 'shift-lama';
const shift = { id: NOW, status: 'OPEN' as const };
const order = (id: string, extra: object): Order => ({
  id, status: 'COMPLETED', paymentStatus: 'PAID', createdAt: '2026-12-28T11:00:00Z', updatedAt: '2026-12-28T12:00:00Z', ...extra,
}) as unknown as Order;
const ids = (orders: Order[]) => orders.map((entry) => entry.id);

test('self-order lunas tetap ada di riwayat kasir walau tidak punya shift pembuat', () => {
  const selfOrder = order('so', { source: 'SELF_ORDER', shiftId: 'shift-self', createdShiftId: 'shift-self', paidShiftId: NOW, completedShiftId: NOW });
  assert.deepEqual(ids(selectCashierShiftOrders([selfOrder], shift)), ['so']);
  assert.equal(shiftOfRecord(selfOrder), NOW);
  assert.deepEqual(ids(selectKitchenDisplayOrders([selfOrder], shift)), ['so']);
});

test('bill shift lama yang dibayar sekarang masuk riwayat shift ini, dan sebaliknya', () => {
  const paidNow = order('a', { createdShiftId: OLD, completedShiftId: OLD, paidShiftId: NOW });
  const paidBefore = order('b', { createdShiftId: NOW, paidShiftId: OLD });
  assert.deepEqual(ids(selectCashierShiftOrders([paidNow, paidBefore], shift)), ['a']);
});

test('pesanan batal ikut shift pembatalan dan bill terbuka selalu tampil', () => {
  const voided = order('v', { status: 'CANCELLED', paymentStatus: 'UNPAID', createdShiftId: OLD, completedShiftId: NOW });
  const open = order('o', { status: 'NEW', paymentStatus: 'UNPAID', createdShiftId: OLD });
  assert.deepEqual(ids(selectCashierShiftOrders([voided, open], shift)), ['v', 'o']);
});

test('riwayat menampilkan yang terakhir dibayar paling atas', () => {
  const early = order('dibayar-dulu', { createdAt: '2026-12-28T12:30:00Z', updatedAt: '2026-12-28T12:35:00Z' });
  const desy = order('baru-dibayar', { createdAt: '2026-12-28T11:01:00Z', updatedAt: '2026-12-28T12:57:00Z' });
  assert.deepEqual(ids(sortOrdersLatestActivity([early, desy])), ['baru-dibayar', 'dibayar-dulu']);
});
