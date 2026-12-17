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
