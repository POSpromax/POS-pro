import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BluetoothPrinterService } from '../src/services/bluetoothPrinter';
import { isTakeAwayNote, summarizeTakeAway } from '../src/utils/takeAway';

const strip = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/\x1B@/g, '').replace(/[\x1B\x1D][\s\S]{2}/g, '');
const item = (id: string, menuName: string, notes?: string, quantity = 1): any => ({ id, menuId: id, menuName, price: 1000, quantity, notes, selectedCondiments: [] });
const base = (extra: Record<string, unknown>): any => ({
  id: 'o', orderNumber: 'POS-1', dailyNumber: 7, type: 'DINE_IN', tableNumber: '5', source: 'POS', createdAt: new Date().toISOString(),
  subtotal: 0, tax: 0, discount: 0, total: 0, items: [item('1', 'Bakso')], ...extra,
});
const kitchen = (order: any, added?: Set<string>) => strip(BluetoothPrinterService.generateKitchenTicketBytes(order, { name: 'X' } as any, { paperSize: '58mm' } as any, [], [], added));
const receipt = (order: any) => strip(BluetoothPrinterService.generateReceiptBytes(order, { name: 'Bakso Ujo' } as any, { paperSize: '58mm' } as any));
const firstLine = (text: string) => text.split('\n')[0].trim();

test('catatan "TA" dari kasir dikenali, kata lain dan larangan tidak', () => {
  for (const note of ['Ta', 'ta', 'TA dada', 'Mentah ta', 'Dibungkus', 'take away', 'takeaway ya', 'bawa pulang']) assert.ok(isTakeAwayNote(note), note);
  for (const note of ['', undefined, 'tanpa seledri', 'minta sambal', 'jangan dibungkus', 'tidak TA', 'tahu saja']) assert.ok(!isTakeAwayNote(note), String(note));
});

test('ringkasan: seluruhnya, sebagian, atau tidak ada', () => {
  assert.deepEqual(summarizeTakeAway(base({ type: 'TAKE_AWAY' })), { all: true, quantity: 1 });
  assert.deepEqual(summarizeTakeAway(base({ items: [item('1', 'Bakso', 'ta', 2), item('2', 'Mie')] })), { all: false, quantity: 2 });
  assert.deepEqual(summarizeTakeAway(base({})), { all: false, quantity: 0 });
});

test('TAKE AWAY ada di baris paling atas struk dapur dan struk bayar, tidak dobel', () => {
  const order = base({ type: 'TAKE_AWAY', tableNumber: '' });
  assert.equal(firstLine(kitchen(order)), 'TAKE AWAY');
  assert.equal(kitchen(order).match(/TAKE AWAY/g)!.length, 1);
  assert.equal(firstLine(receipt(order)), 'TAKE AWAY');
  const partial = base({ items: [item('1', 'Bakso', 'ta', 2), item('2', 'Mie')] });
  assert.match(kitchen(partial), /^\s*ADA TAKE AWAY\s*\n2 porsi dibungkus\nMEJA 5/);
  assert.equal(firstLine(receipt(partial)), 'ADA TAKE AWAY');
  assert.ok(!/TAKE AWAY/.test(kitchen(base({})) + receipt(base({}))));
});

test('tambahan pelanggan mencetak item tambahan saja', () => {
  const text = kitchen(base({ source: 'SELF_ORDER', items: [item('1', 'Bakso'), item('2', 'Es Teh')] }), new Set(['2']));
  assert.match(text, /TAMBAHAN/);
  assert.match(text, /1x Es Teh/);
  assert.ok(!/Bakso/.test(text));
});
