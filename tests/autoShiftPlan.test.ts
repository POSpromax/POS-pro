import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAutoShiftPlan, shiftLabelFromStart } from '../src/utils/autoShiftPlan';

test('pengaturan karyawan mengisi shift otomatis pada hari kerja', () => {
  const plan = buildAutoShiftPlan(
    { workDays: [1, 2, 3, 4, 5, 6], shiftStart: '08:00', shiftEnd: '16:00' },
    '2026-12-21', // Senin
  );
  assert.deepEqual(plan, { startsAt: '08:00', endsAt: '16:00', label: 'PAGI', status: 'SCHEDULED' });
});

test('hari libur rutin dari workDays menjadi OFF otomatis', () => {
  const plan = buildAutoShiftPlan(
    { workDays: [1, 2, 3, 4, 5, 6], shiftStart: '08:00', shiftEnd: '16:00' },
    '2026-12-27', // Minggu
  );
  assert.deepEqual(plan, { startsAt: '00:00', endsAt: '00:00', label: 'LIBUR', status: 'OFF' });
});

test('workDays memakai konvensi 0 = Minggu', () => {
  const sundayOnly = { workDays: [0], shiftStart: '12:00', shiftEnd: '20:00' };
  assert.equal(buildAutoShiftPlan(sundayOnly, '2026-12-27')?.status, 'SCHEDULED');
  assert.equal(buildAutoShiftPlan(sundayOnly, '2026-12-21')?.status, 'OFF');
});

test('pengaturan tanpa jam atau tanpa hari kerja tidak memunculkan rencana', () => {
  assert.equal(buildAutoShiftPlan({ workDays: [1, 2], shiftStart: '', shiftEnd: '16:00' }, '2026-12-21'), null);
  assert.equal(buildAutoShiftPlan({ workDays: [], shiftStart: '08:00', shiftEnd: '16:00' }, '2026-12-21'), null);
  assert.equal(buildAutoShiftPlan(null, '2026-12-21'), null);
});

test('label shift mengikuti jam mulai', () => {
  assert.equal(shiftLabelFromStart('07:00'), 'PAGI');
  assert.equal(shiftLabelFromStart('08:30'), 'PAGI');
  assert.equal(shiftLabelFromStart('12:00'), 'SIANG');
  assert.equal(shiftLabelFromStart('16:00'), 'SORE');
  assert.equal(shiftLabelFromStart('20:00'), 'MALAM');
  assert.equal(shiftLabelFromStart(''), 'SHIFT');
});
