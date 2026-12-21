import test from 'node:test';
import assert from 'node:assert/strict';
import { getMissingRequiredCondiments } from '../src/utils/condimentUtils';
import type { CondimentGroup, MenuItem, OrderItem } from '../src/types/pos';

const menu = { id: 'm1', name: 'Bakso Ujo', category: 'BAKSO', price: 15000, image: '', isAvailable: true } as MenuItem;
const requiredGroup = {
  id: 'g1', name: 'Isian', mode: 'ADD_ON', required: true, minSelect: 1, maxSelect: 3,
  targetCategories: ['BAKSO'], isActive: true, options: [{ id: 'o1', name: 'Mie', price: 0 }, { id: 'o2', name: 'Bihun', price: 0 }],
} as CondimentGroup;
const optionalGroup = {
  id: 'g2', name: 'Topping', mode: 'ADD_ON', required: false, minSelect: 0, maxSelect: 2,
  targetCategories: ['BAKSO'], isActive: true, options: [{ id: 'o3', name: 'Keju', price: 0 }],
} as CondimentGroup;
const item = (selectedCondiments?: OrderItem['selectedCondiments']): OrderItem => ({
  id: 'c1', menuId: 'm1', menuName: 'Bakso Ujo', price: 15000, quantity: 1, category: 'BAKSO', selectedCondiments,
});

test('topping wajib yang belum dipilih terdeteksi', () => {
  const gaps = getMissingRequiredCondiments([item()], [menu], [requiredGroup, optionalGroup], true);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].itemId, 'c1');
  assert.equal(gaps[0].group.name, 'Isian');
  assert.equal(gaps[0].minSelect, 1);
});

test('topping wajib yang sudah dipilih lolos preflight', () => {
  const gaps = getMissingRequiredCondiments(
    [item([{ groupName: 'Isian', options: ['Mie'] }])],
    [menu], [requiredGroup, optionalGroup], true,
  );
  assert.deepEqual(gaps, []);
});

test('grup opsional tidak dianggap penghalang pembayaran', () => {
  const gaps = getMissingRequiredCondiments([item()], [menu], [optionalGroup], true);
  assert.deepEqual(gaps, []);
});

test('saklar Topping OFF: tidak ada toping wajib yang memblokir', () => {
  const gaps = getMissingRequiredCondiments([item()], [menu], [requiredGroup], false);
  assert.deepEqual(gaps, []);
});

test('beberapa item: hanya item tanpa pilihan yang dilaporkan', () => {
  const second = { ...item([{ groupName: 'Isian', options: ['Bihun'] }]), id: 'c2' };
  const gaps = getMissingRequiredCondiments([item(), second], [menu], [requiredGroup], true);
  assert.deepEqual(gaps.map((gap) => gap.itemId), ['c1']);
});

test('minSelect > 1 mensyaratkan jumlah pilihan minimal', () => {
  const multi = { ...requiredGroup, minSelect: 2 } as CondimentGroup;
  assert.equal(getMissingRequiredCondiments([item([{ groupName: 'Isian', options: ['Mie'] }])], [menu], [multi], true).length, 1);
  assert.equal(getMissingRequiredCondiments([item([{ groupName: 'Isian', options: ['Mie', 'Bihun'] }])], [menu], [multi], true).length, 0);
});
