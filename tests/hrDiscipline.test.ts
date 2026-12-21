import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DISCIPLINE_RULES, evaluateStaffDiscipline, normalizeDisciplineRules,
  type DisciplineRecordInput, type DisciplineRules,
} from '../src/utils/hrDiscipline';

const at = (date: string, time: string) => `${date}T${time}:00+07:00`;

const lateDay = (date: string, minutes = 10): DisciplineRecordInput[] => ([
  { staffId: 'u1', type: 'CLOCK_IN', timestamp: at(date, '08:10'), timeZone: 'Asia/Jakarta', status: 'LATE', minutesLate: minutes },
  { staffId: 'u1', type: 'CLOCK_OUT', timestamp: at(date, '16:00'), timeZone: 'Asia/Jakarta' },
]);

const base = (overrides: Partial<Parameters<typeof evaluateStaffDiscipline>[0]> = {}) => ({
  staffId: 'u1', staffName: 'Budi', month: '2026-12', todayKey: '2026-12-20',
  records: [] as DisciplineRecordInput[], leaves: [], workingDays: [] as number[],
  staffWorkDays: [] as number[], joinDate: null as string | null, trackingStart: '2026-11-01',
  rules: DEFAULT_DISCIPLINE_RULES, ...overrides,
});

test('normalizeDisciplineRules: ambang diurutkan & level dilengkapi default', () => {
  const normalized = normalizeDisciplineRules({
    rules: { lateCount: { enabled: true, thresholds: [8, 3, 5] } },
    levels: [{ code: 'sp1', message: 'Halo {nama}' }],
  });
  assert.deepEqual(normalized.rules.lateCount.thresholds, [3, 5, 8]);
  assert.equal(normalized.levels[0].code, 'SP1');
  assert.equal(normalized.levels[1].code, 'SP2');
  assert.equal(normalized.levels[2].code, 'SP3');
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.autoWarn, true);
});

test('5× terlambat 10 menit → SP2, KPI Perlu Perhatian, pesan terisi', () => {
  const records = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].flatMap((date) => lateDay(date, 10));
  const result = evaluateStaffDiscipline(base({ records }));
  assert.equal(result.metrics.lateCount, 5);
  assert.equal(result.metrics.lateMinutes, 50);
  assert.equal(result.suggestedLevel, 2);
  assert.equal(result.suggestedCode, 'SP2');
  assert.equal(result.kpi.label, 'Perlu Perhatian');
  assert.equal(result.kpi.score, 75);
  assert.match(result.suggestedMessage, /Peringatan kedua/);
  assert.match(result.suggestedMessage, /5× terlambat/);
  assert.match(result.suggestedMessage, /Desember 2026/);
  assert.ok(result.triggerReasons.some((reason) => reason.includes('ambang SP2')));
});

test('8× terlambat → SP3 (peringatan keras) & saran cabut akses', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07', '2026-12-08', '2026-12-09'];
  const result = evaluateStaffDiscipline(base({ records: days.flatMap((date) => lateDay(date, 5)) }));
  assert.equal(result.suggestedLevel, 3);
  assert.equal(result.suggestedCode, 'SP3');
  assert.equal(result.suggestedAction, 'REVOKE_ACCESS');
  assert.match(result.suggestedMessage, /Peringatan keras/);
  assert.match(result.suggestedMessage, /akses Anda akan dihapus/);
});

test('alpha dihitung hanya hari kerja tanpa izin; izin APPROVED dibebaskan', () => {
  const workdays = base({ staffWorkDays: [2], workingDays: [2] }); // Selasa: 1, 8, 15 Des sebelum tgl 20
  const noLeave = evaluateStaffDiscipline(workdays);
  assert.equal(noLeave.metrics.absentCount, 3);
  assert.equal(noLeave.suggestedLevel, 3);

  const withLeave = evaluateStaffDiscipline({
    ...workdays,
    leaves: [{ user_id: 'u1', status: 'APPROVED', start_date: '2026-12-08', end_date: '2026-12-08', leave_type: 'SICK' }],
  });
  assert.equal(withLeave.metrics.absentCount, 2);
  assert.equal(withLeave.suggestedLevel, 2);

  const pendingLeave = evaluateStaffDiscipline({
    ...workdays,
    leaves: [{ user_id: 'u1', status: 'PENDING', start_date: '2026-12-08', end_date: '2026-12-08', leave_type: 'SICK' }],
  });
  assert.equal(pendingLeave.metrics.absentCount, 3);
});

test('lupa clock-out: hari lampau tanpa OUT dihitung, sesi hari ini yang masih terbuka tidak', () => {
  const records: DisciplineRecordInput[] = [
    { staffId: 'u1', type: 'CLOCK_IN', timestamp: at('2026-12-10', '08:00'), timeZone: 'Asia/Jakarta' },
    ...lateDay('2026-12-11', 0),
    { staffId: 'u1', type: 'CLOCK_IN', timestamp: at('2026-12-20', '08:00'), timeZone: 'Asia/Jakarta' },
  ];
  const result = evaluateStaffDiscipline(base({ records }));
  assert.equal(result.metrics.missingClockOut, 1);
  assert.equal(result.metrics.presentDays, 3);
  assert.equal(result.suggestedLevel, 1);
  assert.match(result.suggestedMessage, /tidak clock-out/);
  assert.equal(result.kpi.label, 'Waspada');
});

test('aturan dinonaktifkan → tidak ada peringatan', () => {
  const disabled: DisciplineRules = { ...DEFAULT_DISCIPLINE_RULES, enabled: false };
  const result = evaluateStaffDiscipline(base({ records: lateDay('2026-12-01', 90), rules: disabled }));
  assert.equal(result.suggestedLevel, 0);
  assert.equal(result.suggestedCode, '—');
  assert.equal(result.suggestedMessage, '');
  assert.notEqual(result.kpi.tone, 'bad');
});

test('jadwal per tanggal menentukan hari kerja vs OFF untuk alpha', () => {
  // Selasa (hari kerja pengaturan): 1, 8, 15 Des. 1 & 8 dijadwalkan OFF,
  // 15 tetap masuk; plus shift tambahan di Rabu 3 Des (di luar workDays).
  const result = evaluateStaffDiscipline(base({
    staffWorkDays: [2],
    workingDays: [2],
    assignments: [
      { user_id: 'u1', work_date: '2026-12-01', status: 'OFF' },
      { user_id: 'u1', work_date: '2026-12-08', status: 'OFF' },
      { user_id: 'u1', work_date: '2026-12-15', status: 'SCHEDULED' },
      { user_id: 'u1', work_date: '2026-12-03', status: 'SCHEDULED' },
    ],
  }));
  assert.equal(result.metrics.absentCount, 2); // 15 Des + 3 Des
  assert.equal(result.suggestedLevel, 2);
});

test('jadwal per tanggal menimpa pola mingguan: hari libur yang dijadwalkan tetap dihitung', () => {
  const result = evaluateStaffDiscipline(base({
    staffWorkDays: [2],
    workingDays: [2],
    assignments: [
      { user_id: 'u1', work_date: '2026-12-01', status: 'OFF' },
      { user_id: 'u1', work_date: '2026-12-08', status: 'OFF' },
      { user_id: 'u1', work_date: '2026-12-15', status: 'OFF' },
      { user_id: 'u1', work_date: '2026-12-03', status: 'SCHEDULED' }, // Kamis, di luar workDays
    ],
  }));
  assert.equal(result.metrics.absentCount, 1);
  assert.equal(result.suggestedLevel, 1);
});

test('metrik telat dalam menit dapat menjadi pemicu sendiri', () => {
  const custom: DisciplineRules = normalizeDisciplineRules({
    ...DEFAULT_DISCIPLINE_RULES,
    rules: {
      ...DEFAULT_DISCIPLINE_RULES.rules,
      lateCount: { enabled: false, thresholds: [3, 5, 8] },
      lateMinutes: { enabled: true, thresholds: [30, 60, 90] },
    },
  });
  const result = evaluateStaffDiscipline(base({ records: lateDay('2026-12-01', 65), rules: custom }));
  assert.equal(result.suggestedLevel, 2);
  assert.ok(result.triggerReasons.some((reason) => reason.includes('Total telat 65 menit')));
});
