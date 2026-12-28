import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearDeviceSession, readDeviceSession, readDraft, resolveRestoreAction, SELF_ORDER_DEVICE_TTL_MS,
  SELF_ORDER_DRAFT_TTL_MS, writeDeviceSession, writeDraft, type SelfOrderDraft,
} from '../src/utils/selfOrderDevice';

const memory = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
};
const session = { branchId: 'b1', orderId: 'o1', orderNumber: 'SO-1', tableNumber: '9', customerName: 'Rina', sessionToken: 't', savedAt: 1_000 };
const now = Date.parse('2026-12-28T12:00:00Z');
const order = (extra: object) => ({ status: 'NEW' as const, paymentStatus: 'UNPAID' as const, updatedAt: '2026-12-28T11:55:00Z', ...extra });

test('pesanan yang belum lunas langsung dibuka lagi setelah muat ulang', () => {
  for (const status of ['NEW', 'COOKING', 'READY', 'COMPLETED', 'CANCELLED'] as const) {
    assert.equal(resolveRestoreAction(order({ status }), now), 'OPEN', status);
  }
});

test('sudah bayar tetapi makanan belum siap tetap dibuka lagi', () => {
  assert.equal(resolveRestoreAction(order({ paymentStatus: 'PAID' }), now), 'OPEN');
  assert.equal(resolveRestoreAction(order({ paymentStatus: 'PAID', status: 'COOKING' }), now), 'OPEN');
});

test('pesanan selesai atau lama tidak menghalangi halaman depan', () => {
  assert.equal(resolveRestoreAction(order({ paymentStatus: 'PAID', status: 'COMPLETED' }), now), 'KEEP');
  assert.equal(resolveRestoreAction(order({ paymentStatus: 'PAID', updatedAt: '2026-12-28T10:30:00Z' }), now), 'KEEP');
  assert.equal(resolveRestoreAction(null, now), 'FORGET');
});

test('penunjuk pesanan bertahan tanpa izin tambah, terpisah per cabang, dan kedaluwarsa', () => {
  const store = memory();
  writeDeviceSession({ ...session, sessionToken: '' }, store);
  assert.equal(readDeviceSession('b1', 2_000, store)?.orderId, 'o1');
  assert.equal(readDeviceSession('b2', 2_000, store), null);
  assert.equal(readDeviceSession('b1', 1_001 + SELF_ORDER_DEVICE_TTL_MS, store), null);
  writeDeviceSession(session, store);
  clearDeviceSession('b1', store);
  assert.equal(readDeviceSession('b1', 2_000, store), null);
});

test('keranjang yang belum terkirim pulih utuh, termasuk kiriman yang belum terjawab', () => {
  const store = memory();
  const draft = {
    cartItems: [{ id: 'i1', menuId: 'm', menuName: 'Bakso', price: 1, quantity: 1, category: 'BAKSO', notes: undefined }],
    tableNumber: '9', customerName: 'Rina', orderNotes: '', isAddon: false,
    pending: { fingerprint: 'x', order: { id: 'o1', clientRequestId: 'req-1' } }, savedAt: 1_000,
  } as unknown as SelfOrderDraft;
  writeDraft('b1', draft, store);
  const restored = readDraft('b1', 2_000, store);
  assert.equal(restored?.pending?.order.clientRequestId, 'req-1');
  assert.equal(JSON.stringify(restored?.cartItems), JSON.stringify(draft.cartItems));
  assert.equal(readDraft('b1', 1_001 + SELF_ORDER_DRAFT_TTL_MS, store), null);
});

test('penyimpanan rusak atau diblokir tidak membuat halaman gagal', () => {
  const store = memory();
  store.setItem('omnipos_so_device_session_v1:b1', '{rusak');
  assert.equal(readDeviceSession('b1', 2_000, store), null);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.equal(readDeviceSession('b1', 2_000, blocked), null);
  assert.doesNotThrow(() => writeDeviceSession(session, blocked));
});
