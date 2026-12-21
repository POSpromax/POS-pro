import test from 'node:test';
import assert from 'node:assert/strict';
import { isGroupRequired } from '../src/components/POS/CondimentSelectionModal';
import type { CondimentGroup } from '../src/types/pos';

const group = (overrides: Partial<CondimentGroup> = {}): CondimentGroup => ({
  id: 'g1', name: 'Isian', mode: 'ADD_ON', required: false, minSelect: 0, isActive: true, options: [],
  ...overrides,
} as CondimentGroup);

test('POS kasir: topping selalu opsional meski grup diset wajib/minSelect', () => {
  assert.equal(isGroupRequired(group({ required: true }), false), false);
  assert.equal(isGroupRequired(group({ minSelect: 2 }), false), false);
  assert.equal(isGroupRequired(group({ name: 'Isian', selfOrderRole: 'FILLING' } as Partial<CondimentGroup>), false), false);
});

test('Self Order: grup required/minSelect dan KUAH/ISIAN tetap wajib', () => {
  assert.equal(isGroupRequired(group({ required: true }), true), true);
  assert.equal(isGroupRequired(group({ minSelect: 1 }), true), true);
  assert.equal(isGroupRequired(group({ name: 'Kuah' }), true), true);
  assert.equal(isGroupRequired(group({ name: 'Isian' }), true), true);
  assert.equal(isGroupRequired(group({ name: 'Topping', selfOrderRole: 'NONE' }), true), false);
});
