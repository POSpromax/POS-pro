import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeOrderItemContent } from '../src/utils/orderItemIdentity';

const item = (extra: Record<string, unknown> = {}): any => ({
  id: 'a', menuId: 'm1', menuName: 'Bakso', price: 15000, quantity: 1, category: 'BAKSO', status: 'PENDING', selectedCondiments: [], ...extra,
});

test('dapur mengubah status setelah bill dibuka → bill tidak dianggap berubah', () => {
  const opened = [item({ quantity: 2 })];
  const latest = [item({ id: 'b', status: 'DONE', category: 'MAKANAN' }), item({ id: 'c', status: 'PREPARING' })];
  assert.deepEqual(summarizeOrderItemContent(opened), summarizeOrderItemContent(latest));
});

test('perubahan nyata tetap terdeteksi: jumlah, catatan, harga, topping', () => {
  const base = JSON.stringify(summarizeOrderItemContent([item()]));
  for (const change of [
    { quantity: 2 }, { notes: 'TA' }, { price: 16000 }, { selectedCondiments: [{ groupName: 'Kuah', options: ['Pedas'] }] },
  ]) assert.notEqual(JSON.stringify(summarizeOrderItemContent([item(change)])), base, JSON.stringify(change));
});
