/**
 * Evaluasi disiplin & KPI kehadiran karyawan — satu sumber aturan untuk
 * pengaturan HR, evaluasi otomatis, dan pesan peringatan.
 *
 * Aturan disimpan di `branch_hr_config.discipline_rules` (migration 078).
 * Penilaian dihitung dari data absensi nyata (attendance_events) + izin
 * disetujui + hari kerja; tidak ada input manual yang bisa "meloloskan" staff.
 */

export type DisciplineLevelAction = 'NONE' | 'REVOKE_ACCESS' | 'TERMINATE';

export interface DisciplineLevel {
  level: 1 | 2 | 3;
  code: string;
  label: string;
  title: string;
  message: string;
  consequence: string;
  action: DisciplineLevelAction;
}

export interface DisciplineThresholdRule {
  enabled: boolean;
  /** Ambang untuk level 1, 2, 3 (naik bertingkat). */
  thresholds: [number, number, number];
}

export interface DisciplineRules {
  enabled: boolean;
  /** Terbitkan peringatan otomatis saat evaluasi dijalankan. */
  autoWarn: boolean;
  /** Kirim notifikasi ke kotak masuk & lonceng karyawan. */
  notifyEmployee: boolean;
  /** Karyawan wajib menekan "Saya mengerti" sebelum peringatan dianggap dibaca. */
  requireAcknowledge: boolean;
  rules: {
    lateCount: DisciplineThresholdRule;
    lateMinutes: DisciplineThresholdRule;
    absentCount: DisciplineThresholdRule;
    missingClockOut: DisciplineThresholdRule;
  };
  levels: [DisciplineLevel, DisciplineLevel, DisciplineLevel];
}

export const DISCIPLINE_RULE_LABEL: Record<keyof DisciplineRules['rules'], string> = {
  lateCount: 'Jumlah terlambat (kali)',
  lateMinutes: 'Total menit terlambat',
  absentCount: 'Alpha / tidak masuk tanpa izin (hari)',
  missingClockOut: 'Lupa absen clock-out (kali)',
};

export const DEFAULT_DISCIPLINE_RULES: DisciplineRules = {
  enabled: true,
  autoWarn: true,
  notifyEmployee: true,
  requireAcknowledge: true,
  rules: {
    lateCount: { enabled: true, thresholds: [3, 5, 8] },
    lateMinutes: { enabled: false, thresholds: [60, 120, 180] },
    absentCount: { enabled: true, thresholds: [1, 2, 3] },
    missingClockOut: { enabled: true, thresholds: [1, 2, 3] },
  },
  levels: [
    {
      level: 1,
      code: 'SP1',
      label: 'Peringatan 1',
      title: 'Peringatan Disiplin Absensi',
      message: 'Anda memiliki {violations} pada periode {periodLabel}. Mohon perbaiki kedisiplinan absensi Anda.',
      consequence: 'Pembinaan oleh manajemen.',
      action: 'NONE',
    },
    {
      level: 2,
      code: 'SP2',
      label: 'Peringatan 2',
      title: 'Peringatan Kedua Disiplin Absensi',
      message: 'Peringatan kedua: {violations} pada periode {periodLabel}. Pelanggaran berulang dapat berujung pada pencabutan akses.',
      consequence: 'Pembinaan lanjutan dan evaluasi kinerja.',
      action: 'NONE',
    },
    {
      level: 3,
      code: 'SP3',
      label: 'Peringatan Keras',
      title: 'Peringatan Keras Disiplin Absensi',
      message: 'Peringatan keras: Anda tidak disiplin absensi ({violations}) pada periode {periodLabel}. Jika terus berulang, akses Anda akan dihapus dan kerja sama akan diputus.',
      consequence: 'Akses dapat dicabut dan kerja sama diputus.',
      action: 'REVOKE_ACCESS',
    },
  ],
};

const clampThreshold = (value: unknown, fallback: number) => {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(999, number));
};

const normalizeThresholdRule = (
  input: unknown,
  fallback: DisciplineThresholdRule,
): DisciplineThresholdRule => {
  const raw = (input && typeof input === 'object' ? input : {}) as {
    enabled?: unknown;
    thresholds?: unknown;
  };
  const source = Array.isArray(raw.thresholds) ? raw.thresholds : fallback.thresholds;
  const thresholds = [0, 1, 2].map((index) =>
    clampThreshold(source[index], fallback.thresholds[index]),
  ).sort((left, right) => left - right) as [number, number, number];
  // Ambang harus tidak menurun: SP2 >= SP1, SP3 >= SP2.
  for (let index = 1; index < thresholds.length; index += 1) {
    if (thresholds[index] < thresholds[index - 1]) thresholds[index] = thresholds[index - 1];
  }
  return { enabled: raw.enabled !== false, thresholds };
};

const normalizeAction = (value: unknown, fallback: DisciplineLevelAction): DisciplineLevelAction =>
  value === 'NONE' || value === 'REVOKE_ACCESS' || value === 'TERMINATE' ? value : fallback;

const normalizeLevel = (input: unknown, fallback: DisciplineLevel, level: 1 | 2 | 3): DisciplineLevel => {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = (key: keyof DisciplineLevel, max: number) => {
    const value = typeof raw[key] === 'string' ? String(raw[key]).trim() : '';
    return value ? value.slice(0, max) : String(fallback[key]);
  };
  return {
    level,
    code: text('code', 12).toUpperCase(),
    label: text('label', 40),
    title: text('title', 100),
    message: text('message', 600),
    consequence: text('consequence', 300),
    action: normalizeAction(raw.action, fallback.action),
  };
};

/** Normalisasi konfigurasi dari DB/klien agar selalu lengkap & aman. */
export const normalizeDisciplineRules = (input: unknown): DisciplineRules => {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<DisciplineRules>;
  const rules = (raw.rules && typeof raw.rules === 'object' ? raw.rules : {}) as Partial<DisciplineRules['rules']>;
  const levels = Array.isArray(raw.levels) ? raw.levels : [];
  return {
    enabled: raw.enabled !== false,
    autoWarn: raw.autoWarn !== false,
    notifyEmployee: raw.notifyEmployee !== false,
    requireAcknowledge: raw.requireAcknowledge !== false,
    rules: {
      lateCount: normalizeThresholdRule(rules.lateCount, DEFAULT_DISCIPLINE_RULES.rules.lateCount),
      lateMinutes: normalizeThresholdRule(rules.lateMinutes, DEFAULT_DISCIPLINE_RULES.rules.lateMinutes),
      absentCount: normalizeThresholdRule(rules.absentCount, DEFAULT_DISCIPLINE_RULES.rules.absentCount),
      missingClockOut: normalizeThresholdRule(rules.missingClockOut, DEFAULT_DISCIPLINE_RULES.rules.missingClockOut),
    },
    levels: [0, 1, 2].map((index) =>
      normalizeLevel(levels[index], DEFAULT_DISCIPLINE_RULES.levels[index], (index + 1) as 1 | 2 | 3),
    ) as [DisciplineLevel, DisciplineLevel, DisciplineLevel],
  };
};

// ── Evaluasi ─────────────────────────────────────────────────────────────────

export interface DisciplineRecordInput {
  staffId: string;
  type: string;
  timestamp: string;
  timeZone?: string;
  status?: string;
  minutesLate?: number;
}

export interface DisciplineLeaveInput {
  user_id: string;
  status?: string;
  start_date: string;
  end_date: string;
  leave_type?: string;
}

export interface DisciplineMetrics {
  lateCount: number;
  lateMinutes: number;
  absentCount: number;
  missingClockOut: number;
  presentDays: number;
  scheduledDays: number;
}

export interface DisciplineKpi {
  score: number;
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
}

export interface DisciplineEvaluation {
  staffId: string;
  staffName: string;
  month: string;
  metrics: DisciplineMetrics;
  kpi: DisciplineKpi;
  suggestedLevel: 0 | 1 | 2 | 3;
  suggestedCode: string;
  suggestedTitle: string;
  suggestedMessage: string;
  suggestedConsequence: string;
  suggestedAction: DisciplineLevelAction;
  triggerReasons: string[];
}

const ATTENDANCE_TIME_ZONE = 'Asia/Jakarta';
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const getDateFormatter = (timeZone: string) => {
  let formatter = dateFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormatterCache.set(timeZone, formatter);
  }
  return formatter;
};
const dateKeyOf = (record: DisciplineRecordInput) => {
  const parts = getDateFormatter(record.timeZone || ATTENDANCE_TIME_ZONE).formatToParts(new Date(record.timestamp));
  let year = '', month = '', day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
};

export interface EvaluateDisciplineParams {
  staffId: string;
  staffName: string;
  month: string;
  todayKey: string;
  records: DisciplineRecordInput[];
  leaves: DisciplineLeaveInput[];
  workingDays: number[];
  staffWorkDays?: number[];
  joinDate?: string | null;
  trackingStart?: string | null;
  rules: DisciplineRules;
  /** Jadwal per tanggal (067): bila ada, menggantikan pola hari kerja mingguan. */
  assignments?: Array<{ user_id?: string; work_date?: string; status?: string }>;
}

const monthLabel = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number);
  if (!year || !monthNumber) return month;
  return new Date(year, monthNumber - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
};

export const evaluateStaffDiscipline = (params: EvaluateDisciplineParams): DisciplineEvaluation => {
  const rules = normalizeDisciplineRules(params.rules);
  const [year, monthNumber] = params.month.split('-').map(Number);
  const totalDays = year && monthNumber ? new Date(year, monthNumber, 0).getDate() : 0;
  const workDays = params.staffWorkDays?.length ? params.staffWorkDays : params.workingDays;
  const approvedLeaves = params.leaves.filter((leave) => leave.status === 'APPROVED');
  const joinKey = params.joinDate ? String(params.joinDate).slice(0, 10) : '';
  const trackingStart = params.trackingStart || '';
  const recordsByDate = new Map<string, DisciplineRecordInput[]>();
  for (const record of params.records) {
    const key = dateKeyOf(record);
    if (!key.startsWith(`${params.month}-`)) continue;
    const list = recordsByDate.get(key);
    if (list) list.push(record);
    else recordsByDate.set(key, [record]);
  }

  // Jadwal per tanggal (bila diisi HR) menentukan hari kerja/OFF sebenarnya;
  // fallback ke pola mingguan pengaturan karyawan (workDays) untuk hari tanpa
  // assignment. OFF/CANCELLED tidak dihitung alpha; shift di hari libur tetap
  // dihitung sebagai hari kerja terjadwal.
  const assignmentStatusByDate = new Map<string, string>();
  for (const assignment of params.assignments || []) {
    if (assignment.user_id && assignment.user_id !== params.staffId) continue;
    if (!assignment.work_date || !assignment.work_date.startsWith(`${params.month}-`)) continue;
    assignmentStatusByDate.set(assignment.work_date, String(assignment.status || 'SCHEDULED').toUpperCase());
  }

  let lateCount = 0;
  let lateMinutes = 0;
  let absentCount = 0;
  let missingClockOut = 0;
  let presentDays = 0;
  let scheduledDays = 0;

  for (let day = 1; day <= totalDays; day += 1) {
    const dateKey = `${params.month}-${String(day).padStart(2, '0')}`;
    const dayRecords = (recordsByDate.get(dateKey) || [])
      .slice()
      .sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp));
    const clockIns = dayRecords.filter((record) => record.type === 'CLOCK_IN');
    const clockOuts = dayRecords.filter((record) => record.type === 'CLOCK_OUT');
    if (clockIns.length > 0) {
      presentDays += 1;
      lateCount += clockIns.filter((record) => record.status === 'LATE' || Number(record.minutesLate || 0) > 0).length;
      lateMinutes += clockIns.reduce((sum, record) => sum + Math.max(0, Number(record.minutesLate || 0)), 0);
      // Pasangkan IN→OUT berurutan; sisa IN tanpa OUT = lupa clock-out.
      // Hari ini yang masih terbuka (sedang bekerja) tidak dihitung pelanggaran.
      if (clockIns.length > clockOuts.length && dateKey < params.todayKey) missingClockOut += 1;
      continue;
    }
    const coveredByLeave = approvedLeaves.some((leave) => leave.start_date <= dateKey && dateKey <= leave.end_date);
    if (coveredByLeave) continue;
    const explicitStatus = assignmentStatusByDate.get(dateKey);
    const scheduledOnDay = explicitStatus !== undefined
      ? explicitStatus !== 'OFF' && explicitStatus !== 'CANCELLED'
      : workDays.includes(new Date(`${dateKey}T00:00:00`).getDay());
    if (!scheduledOnDay) continue;
    scheduledDays += 1;
    if (dateKey >= params.todayKey) continue;
    if (trackingStart && dateKey < trackingStart) continue;
    if (joinKey && dateKey < joinKey) continue;
    absentCount += 1;
  }

  scheduledDays += presentDays;
  const metrics: DisciplineMetrics = {
    lateCount,
    lateMinutes,
    absentCount,
    missingClockOut,
    presentDays,
    scheduledDays,
  };

  // Objek mutable: TS tidak melacak perubahan di dalam closure `consider`.
  const levelState: { value: 0 | 1 | 2 | 3 } = { value: 0 };
  const triggerReasons: string[] = [];
  const consider = (key: keyof DisciplineRules['rules'], value: number, label: string, unit: string) => {
    const rule = rules.rules[key];
    if (!rule.enabled) return;
    for (let level = 1; level <= 3; level += 1) {
      const threshold = rule.thresholds[level - 1];
      if (threshold > 0 && value >= threshold) {
        triggerReasons.push(`${label} ${value}${unit} (ambang ${rules.levels[level - 1].code}: ${threshold}${unit})`);
        if (level > levelState.value) levelState.value = level as 1 | 2 | 3;
      }
    }
  };
  if (rules.enabled) {
    consider('lateCount', lateCount, 'Terlambat', '×');
    consider('lateMinutes', lateMinutes, 'Total telat', ' menit');
    consider('absentCount', absentCount, 'Alpha', ' hari');
    consider('missingClockOut', missingClockOut, 'Lupa clock-out', '×');
  }
  const suggestedLevel = levelState.value;

  const violationParts: string[] = [];
  if (lateCount > 0) violationParts.push(`${lateCount}× terlambat`);
  if (absentCount > 0) violationParts.push(`${absentCount} hari alpha`);
  if (missingClockOut > 0) violationParts.push(`${missingClockOut}× tidak clock-out`);
  const violations = violationParts.join(', ') || 'tidak ada pelanggaran';
  const levelConfig = suggestedLevel > 0 ? rules.levels[suggestedLevel - 1] : null;
  const replacements: Record<string, string> = {
    '{periodLabel}': monthLabel(params.month),
    '{period}': params.month,
    '{lateCount}': String(lateCount),
    '{lateMinutes}': String(lateMinutes),
    '{absentCount}': String(absentCount),
    '{missingClockOut}': String(missingClockOut),
    '{violations}': violations,
    '{nama}': params.staffName,
  };
  const applyReplacements = (template: string) =>
    template.replace(/\{(?:periodLabel|period|lateCount|lateMinutes|absentCount|missingClockOut|violations|nama)\}/g,
      (token) => replacements[token] ?? token);

  let score = 100;
  score -= lateCount * 4;
  score -= Math.floor(lateMinutes / 10);
  score -= absentCount * 12;
  score -= missingClockOut * 6;
  score = Math.max(0, Math.min(100, score));
  let kpi: DisciplineKpi;
  if (suggestedLevel === 3) kpi = { score, label: 'Kritis', tone: 'bad' };
  else if (suggestedLevel === 2) kpi = { score, label: 'Perlu Perhatian', tone: 'bad' };
  else if (suggestedLevel === 1) kpi = { score, label: 'Waspada', tone: 'warn' };
  else if (lateCount === 0 && absentCount === 0 && missingClockOut === 0) kpi = { score, label: 'Disiplin Baik', tone: 'good' };
  else kpi = { score, label: 'Cukup', tone: 'warn' };

  return {
    staffId: params.staffId,
    staffName: params.staffName,
    month: params.month,
    metrics,
    kpi,
    suggestedLevel,
    suggestedCode: levelConfig?.code || (suggestedLevel === 0 ? '—' : `SP${suggestedLevel}`),
    suggestedTitle: levelConfig?.title || '',
    suggestedMessage: levelConfig ? applyReplacements(levelConfig.message) : '',
    suggestedConsequence: levelConfig?.consequence || '',
    suggestedAction: levelConfig?.action || 'NONE',
    triggerReasons,
  };
};

export const describeDisciplineTrigger = (evaluation: DisciplineEvaluation) =>
  evaluation.suggestedLevel > 0 ? evaluation.triggerReasons.join(' · ') : 'Tidak ada pelanggaran pada aturan aktif';
