import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BluetoothPrinterService } from '../src/services/bluetoothPrinter';

const strip = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/[\x1B\x1D][\s\S]{2}/g, '');

test('tiket dapur menggabung menu sama, memisah varian isian, dan menyorot catatan', () => {
  const order: any = {
    id: 'o1', orderNumber: 'SO-1', dailyNumber: 7, type: 'DINE_IN', tableNumber: '5', source: 'SELF_ORDER',
    createdAt: new Date().toISOString(), notes: 'Sendok 3',
    items: [
      { menuId: 'm1', menuName: 'Bakso Komplit', quantity: 1, selectedCondiments: [{ groupName: 'Isian', options: ['Mie'] }] },
      { menuId: 'm1', menuName: 'Bakso Komplit', quantity: 1, selectedCondiments: [{ groupName: 'Isian', options: ['Bihun'] }], notes: 'Tanpa seledri' },
      { menuId: 'm1', menuName: 'Bakso Komplit', quantity: 1, selectedCondiments: [{ groupName: 'Isian', options: ['Mie'] }] },
    ],
  };
  const raw = BluetoothPrinterService.generateKitchenTicketBytes(order, { name: 'X' } as any, { paperSize: '58mm' } as any);
  const text = strip(raw);
  assert.match(text, /MEJA 5/);
  assert.match(text, /3x Bakso Komplit/);
  // Nama menu 2x proporsional (GS ! 0x11), bukan tinggi-saja (GS ! 0x01) yang membuat huruf kurus.
  assert.ok(new TextDecoder().decode(raw).includes('\x1D\x21\x11\x1B\x45\x013x Bakso'));
  assert.ok(!new TextDecoder().decode(raw).includes('\x1D\x21\x01'));
  assert.match(text, /\[A\] 2x[\s\S]*- Isian: Mie[\s\S]*\[B\] 1x[\s\S]*- Isian: Bihun/);
  assert.match(text, /CATATAN: Tanpa seledri/);
  assert.match(text, /CATATAN PESANAN: Sendok 3/);
  assert.match(text, /TOTAL ITEM: 3/);
  // Catatan dicetak inverse (GS B 1) agar menonjol.
  assert.ok(new TextDecoder().decode(raw).includes('\x1D\x42\x01'));
});

const mixedOrder = (extra: object = {}): any => ({
  id: 'o2', orderNumber: 'POS-2', type: 'DINE_IN', tableNumber: '8', status: 'NEW', createdAt: new Date().toISOString(),
  items: [
    { id: 'f1', menuId: 'm1', menuName: 'Bakso Urat', category: 'BAKSO', quantity: 2 },
    { id: 'd1', menuId: 'm2', menuName: 'Es Teh', category: 'MINUMAN', quantity: 3 },
  ],
  ...extra,
});
const ticket = (order: any, station?: { label: string; itemIds: Set<string> }, addedIds?: Set<string>) => strip(
  BluetoothPrinterService.generateKitchenTicketBytes(order, { name: 'X' } as any, { paperSize: '58mm' } as any, [], [], addedIds, station),
);
const FOOD = { label: 'MAKANAN', itemIds: new Set(['f1']) };
const DRINK = { label: 'MINUMAN', itemIds: new Set(['d1']) };

test('tiket stasiun hanya memuat item stasiunnya, tanpa label TAMBAHAN', () => {
  const food = ticket(mixedOrder(), FOOD);
  assert.match(food, /KHUSUS MAKANAN[\s\S]*2x Bakso Urat[\s\S]*TOTAL ITEM: 2 /);
  assert.doesNotMatch(food, /Es Teh|TAMBAHAN/);
  const drink = ticket(mixedOrder(), DRINK);
  assert.match(drink, /KHUSUS MINUMAN[\s\S]*3x Es Teh[\s\S]*TOTAL ITEM: 3 /);
  assert.doesNotMatch(drink, /Bakso Urat|TAMBAHAN/);
});

test('tanpa filter stasiun tiket tetap memuat semua item', () => {
  const all = ticket(mixedOrder());
  assert.match(all, /Bakso Urat[\s\S]*Es Teh[\s\S]*TOTAL ITEM: 5 /);
  assert.doesNotMatch(all, /KHUSUS|TAMBAHAN/);
});

test('cetak ulang stasiun yang sudah selesai tidak berganti menjadi item stasiun lain', () => {
  const order = mixedOrder();
  order.items[1].status = 'DONE';
  const drink = ticket(order, DRINK);
  assert.match(drink, /3x Es Teh/);
  assert.doesNotMatch(drink, /Bakso Urat/);
});

test('take away pada tiket stasiun dihitung dari item yang tercetak', () => {
  const order = mixedOrder();
  order.items[0].notes = 'TA';
  assert.match(ticket(order, FOOD), /TAKE AWAY/);
  assert.doesNotMatch(ticket(order, DRINK), /TAKE AWAY/);
});
