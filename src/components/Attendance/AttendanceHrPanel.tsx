import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CalendarDays, ChevronRight, Clock3, FileCheck2, History, MessageCircle, Minus,
  Paperclip, Plus, Save, Send, Settings2, ShieldAlert, UserRoundSearch, Users, WalletCards, X,
} from 'lucide-react';
import type { AttendanceRecord, Branch, UserAccount } from '../../types/pos';
import { uploadImage } from '../../services/cloudinaryMedia';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { ShiftSchedulePanel } from './ShiftSchedulePanel';
import { AttendanceLocationsPanel } from './AttendanceLocationsPanel';
import { DisciplinePanel } from './DisciplinePanel';
import { PerformanceCulturePenaltyPanel } from './PerformanceCulturePenaltyPanel';
import { createJournalEntry } from '../../services/accountingService';
import {
  DEFAULT_DISCIPLINE_RULES, normalizeDisciplineRules, type DisciplineRules,
} from '../../utils/hrDiscipline';
import { cloudReadiness } from '../../lib/runtimeEnv';
import { loadSchedule, type ShiftAssignment } from '../../services/scheduleService';
import { listCloudBranches } from '../../services/branchService';
import {
  buildWhatsAppSlipUrl,
  calculatePayslip,
  finalizePayrollPeriod,
  loadHrData,
  lockPayrollPeriod,
  markPayrollPaid,
  requestKasbon,
  reviewKasbon,
  reviewLeave,
  savePayrollProfile,
  saveHrConfig,
  savePayrollAdjustment,
  submitLeave,
  type HrData,
  type HrConfig,
  type KasbonRecord,
  type PayrollProfile,
} from '../../services/hrService';

interface Props {
  activeUser: UserAccount;
  staffAccounts: UserAccount[];
  currentBranch: Branch;
  attendanceRecords: AttendanceRecord[];
  terminalMode: boolean;
  onShowToast: (title: string, message: string) => void;
  initialTab?: 'HISTORY' | 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE';
  /** Mode terpusat dari Hub SDM & Payroll: tab dikendalikan dari luar agar tidak dobel tab bar. */
  controlledTab?: 'HISTORY' | 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE';
  hideInnerTabs?: boolean;
  /** Pintasan buka menu Jurnal & Akuntansi → Rekomendasi setelah finalisasi payroll. */
  onNavigateAccounting?: () => void;
}

const MANAGEMENT = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'];
const money = (value: number) => `Rp ${Number(value || 0).toLocaleString('id-ID')}`;

/** Label stasiun dari jam mulai — dipakai bila jadwal tidak membawa label template. */
const shiftLabelFromTimes = (startsAt: string, endsAt: string) => {
  const startHour = Number(String(startsAt || '').split(':')[0]);
  if (!Number.isFinite(startHour)) return 'SHIFT';
  if (startHour < 11) return 'PAGI';
  if (startHour < 15) return 'SIANG';
  if (startHour < 18) return 'SORE';
  return 'MALAM';
};
const ATTENDANCE_FALLBACK_TIME_ZONE = 'Asia/Jakarta';

// Cache formatter per zona waktu: mencegah pembuatan ribuan instance Intl.DateTimeFormat
// yang sebelumnya memblokir main thread saat merender & men-scroll matriks 31 hari.
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const getDateFormatter = (timeZone: string) => {
  let formatter = dateFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    });
    dateFormatterCache.set(timeZone, formatter);
  }
  return formatter;
};

const clockFormatterCache = new Map<string, Intl.DateTimeFormat>();
const getClockFormatter = (timeZone: string) => {
  let formatter = clockFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    clockFormatterCache.set(timeZone, formatter);
  }
  return formatter;
};

const dateKeyInTimeZone = (timestamp: string, timeZone = ATTENDANCE_FALLBACK_TIME_ZONE) => {
  const parts = getDateFormatter(timeZone || ATTENDANCE_FALLBACK_TIME_ZONE).formatToParts(new Date(timestamp));
  let year = '', month = '', day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
};
const dateKeyForRecord = (record: AttendanceRecord) => dateKeyInTimeZone(record.timestamp, record.timeZone);
const clockMinuteInTimeZone = (timestamp: string, timeZone = ATTENDANCE_FALLBACK_TIME_ZONE) => {
  const parts = getClockFormatter(timeZone || ATTENDANCE_FALLBACK_TIME_ZONE).formatToParts(new Date(timestamp));
  let hour = 0, minute = 0;
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value);
    else if (part.type === 'minute') minute = Number(part.value);
  }
  return hour * 60 + minute;
};

// Cache per objek record: record yang sama dipakai beberapa kali (grouping,
// filter rentang, matriks, detail). Menghindari formatToParts berulang.
const recordDateKeyCache = new WeakMap<AttendanceRecord, string>();
const recordClockMinuteCache = new WeakMap<AttendanceRecord, number>();
const cachedRecordDateKey = (record: AttendanceRecord) => {
  let value = recordDateKeyCache.get(record);
  if (value === undefined) {
    value = dateKeyForRecord(record);
    recordDateKeyCache.set(record, value);
  }
  return value;
};
const cachedRecordClockMinute = (record: AttendanceRecord) => {
  let value = recordClockMinuteCache.get(record);
  if (value === undefined) {
    value = clockMinuteInTimeZone(record.timestamp, record.timeZone);
    recordClockMinuteCache.set(record, value);
  }
  return value;
};
const currentJakartaDate = () => dateKeyInTimeZone(new Date().toISOString());

// Status kinerja (reward otomatis) dari KPI kehadiran. Dipakai badge di report.
const performanceStatus = (present: number, attendanceRate: number, punctuality: number, absent: number): { label: string; tone: string } => {
  if (present === 0) return { label: 'Belum Ada Presensi', tone: 'bg-slate-100 text-slate-500 ring-1 ring-inset ring-slate-200/80' };
  if (absent === 0 && attendanceRate >= 95 && punctuality >= 95) return { label: 'Teladan', tone: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80' };
  if (attendanceRate >= 85 && punctuality >= 80) return { label: 'Baik', tone: 'bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-200/80' };
  if (attendanceRate >= 70) return { label: 'Cukup', tone: 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200/80' };
  return { label: 'Perlu Perhatian', tone: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200/80' };
};
const DEFAULT_HR_CONFIG: HrConfig = {
  leaveReasons: [
    { code: 'SICK', label: 'Sakit', enabled: true, paid: true },
    { code: 'PERMIT', label: 'Izin pribadi', enabled: true, paid: true },
    { code: 'ANNUAL', label: 'Cuti tahunan', enabled: true, paid: true },
    { code: 'UNPAID', label: 'Izin tanpa dibayar', enabled: true, paid: false },
  ],
  latePenaltyGraceMinutes: 0,
  latePenaltyTiers: [
    { maxMinutes: 15, amount: 0 },
    { maxMinutes: 30, amount: 0 },
    { maxMinutes: 60, amount: 0 },
  ],
  overtimeMinMinutes: 30,
  workingDays: [1, 2, 3, 4, 5, 6],
  disciplineRules: DEFAULT_DISCIPLINE_RULES,
};

export const AttendanceHrPanel = React.memo(function AttendanceHrPanel({ activeUser, staffAccounts, currentBranch, attendanceRecords, terminalMode, onShowToast, initialTab = 'HISTORY', controlledTab, hideInnerTabs = false, onNavigateAccounting }: Props) {
  const canManage = MANAGEMENT.includes(activeUser.role) && !terminalMode;
  const [internalTab, setInternalTab] = useState<'HISTORY' | 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE'>(controlledTab || initialTab);
  const tab = controlledTab || internalTab;
  const setTab = (next: 'HISTORY' | 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE') => setInternalTab(next);
  const [postingJournal, setPostingJournal] = useState(false);
  const [data, setData] = useState<HrData>({ canManage, leaveRequests: [], payrollProfiles: [] });
  // Jadwal shift per tanggal (067) untuk ditampilkan di tabel absen; fallback ke
  // pengaturan karyawan (shiftStart/shiftEnd/workDays) bila belum ada assignment.
  const [scheduleAssignments, setScheduleAssignments] = useState<ShiftAssignment[]>([]);
  const [scheduleLoadedMonth, setScheduleLoadedMonth] = useState('');
  // Daftar cabang untuk penanda lokasi (kode BGR-01/BGR-02) pada matriks gabungan.
  const [branchList, setBranchList] = useState<Branch[]>([]);
  const [matrixBranchFilter, setMatrixBranchFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const refreshInFlight = useRef(false);
  const [detailStaff, setDetailStaff] = useState<UserAccount | null>(null);
  // Tanggal yang diklik di matriks; null = tampilkan riwayat 30 hari.
  const [detailDateKey, setDetailDateKey] = useState<string | null>(null);
  const openStaffDetail = (staff: UserAccount, dateKey: string | null = null) => { setDetailStaff(staff); setDetailDateKey(dateKey); };
  const [leave, setLeave] = useState({ leaveType: 'SICK', startDate: '', endDate: '', reason: '' });
  const [attachment, setAttachment] = useState<File | null>(null);
  const [payrollStaff, setPayrollStaff] = useState<UserAccount | null>(null);
  const [payroll, setPayroll] = useState({ baseSalary: 0, mealAllowance: 0, transportAllowance: 0, overtimeHourlyRate: 0, lateDeductionPerMinute: 0 });
  const [attendanceRange, setAttendanceRange] = useState<'MONTH' | 'WEEK' | 'DATE'>('MONTH');
  const [attendanceMonth, setAttendanceMonth] = useState(() => currentJakartaDate().slice(0, 7));
  const [attendanceDate, setAttendanceDate] = useState(() => currentJakartaDate());
  const [hrConfigDraft, setHrConfigDraft] = useState<HrConfig>(DEFAULT_HR_CONFIG);

  // ── Kasbon state ────────────────────────────────────────────────────────────
  const [kasbonStaff, setKasbonStaff]   = useState<UserAccount | null>(null);
  const [kasbonAmount, setKasbonAmount] = useState<number | ''>('');
  const [kasbonReason, setKasbonReason] = useState('');
  const [kasbonMonth, setKasbonMonth]   = useState<string>('');   // "YYYY-MM"

  // ── Payslip state ───────────────────────────────────────────────────────────
  const [slipStaff, setSlipStaff]       = useState<UserAccount | null>(null);
  const [historyStaff, setHistoryStaff] = useState<UserAccount | null>(null);
  // Konsolidasi kantor pusat: rekap seluruh cabang (BACA saja).
  // Payroll & HR satu per tenant (cabang HR); mode konsolidasi tidak diperlukan lagi.
  const [scopeAll] = useState(false);
  const [bonusDraft, setBonusDraft]     = useState<number | ''>('');
  const [savingBonus, setSavingBonus]   = useState(false);
  const [slipPeriod, setSlipPeriod]     = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  const refresh = useCallback(async (silent = false) => {
    if (!cloudReadiness.supabase) return;
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    if (!silent) {
      setLoading(true);
      setError('');
    }
    // Tanpa filter periode: memuat SELURUH snapshot payroll agar histori gaji
    // lintas bulan tersedia (jumlahnya kecil: beberapa staff × beberapa bulan).
    try {
      setData(await loadHrData(currentBranch.id, undefined, scopeAll ? 'ALL' : undefined));
      setError('');
    }
    catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : 'Data HR gagal dimuat');
    } finally {
      refreshInFlight.current = false;
      if (!silent) setLoading(false);
    }
  }, [currentBranch.id, scopeAll]);

  useEffect(() => { void refresh(); }, [refresh, activeUser.id]);
  // HR memakai polling ringan + refresh saat tab kembali aktif. Satu snapshot
  // bersama menjaga semua izin/kasbon terlihat tanpa subscription per baris.
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    const timer = window.setInterval(refreshWhenVisible, 90_000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [refresh]);
  // Notifikasi HR (lonceng header): buka tab yang relevan & muat ulang antrean.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const next = (event as CustomEvent<string>).detail;
      if (next === 'LEAVE' || next === 'DISCIPLINE' || ((next === 'SCHEDULE' || next === 'PAYROLL') && canManage)) {
        setTab(next as 'LEAVE' | 'DISCIPLINE' | 'SCHEDULE' | 'PAYROLL');
      } else if (next) setTab('LEAVE');
      void refresh();
    };
    const onRefresh = () => { void refresh(); };
    window.addEventListener('hr:open-tab', onOpen);
    window.addEventListener('hr:refresh', onRefresh);
    return () => {
      window.removeEventListener('hr:open-tab', onOpen);
      window.removeEventListener('hr:refresh', onRefresh);
    };
  }, [currentBranch.id, scopeAll, canManage, refresh]);
  useEffect(() => { setHrConfigDraft(data.hrConfig || DEFAULT_HR_CONFIG); }, [data.hrConfig]);
  useEffect(() => {
    if (!slipStaff) return;
    const adj = (data.payrollAdjustments || []).find((a) => a.user_id === slipStaff.id && a.period === slipPeriod);
    setBonusDraft(adj?.bonus || '');
  }, [slipStaff, slipPeriod, data.payrollAdjustments]);

  const saveBonus = async (staff: UserAccount) => {
    if (scopeAll) { onShowToast('Mode Konsolidasi', 'Pindah ke OUTLET INI untuk mengatur bonus.'); return; }
    setSavingBonus(true);
    try {
      await savePayrollAdjustment({ branchId: currentBranch.id, userId: staff.id, period: slipPeriod, bonus: Number(bonusDraft) || 0 });
      await refresh();
      onShowToast('Bonus Disimpan', `Bonus ${staff.name} untuk ${slipPeriod} tersimpan. Untuk periode terfinalisasi, finalisasi ulang agar masuk snapshot.`);
    } catch (err) { onShowToast('Bonus Gagal', err instanceof Error ? err.message : 'Bonus tidak dapat disimpan.'); }
    finally { setSavingBonus(false); }
  };

  // Editor tingkat penalty telat (branch_hr_config.latePenaltyTiers).
  const defaultTiers = DEFAULT_HR_CONFIG.latePenaltyTiers || [];
  const tiersDraft = hrConfigDraft.latePenaltyTiers?.length ? hrConfigDraft.latePenaltyTiers : defaultTiers;
  const baseTiers = () => (hrConfigDraft.latePenaltyTiers?.length ? hrConfigDraft.latePenaltyTiers : defaultTiers);
  const updateTier = (i: number, patch: Partial<{ maxMinutes: number; amount: number }>) =>
    setHrConfigDraft((c) => ({ ...c, latePenaltyTiers: baseTiers().map((t, idx) => (idx === i ? { ...t, ...patch } : t)) }));
  const addTier = () =>
    setHrConfigDraft((c) => {
      const base = baseTiers();
      return { ...c, latePenaltyTiers: [...base, { maxMinutes: (base[base.length - 1]?.maxMinutes || 0) + 30, amount: 0 }].slice(0, 6) };
    });
  const removeTier = (i: number) =>
    setHrConfigDraft((c) => {
      const base = baseTiers();
      return { ...c, latePenaltyTiers: base.length > 1 ? base.filter((_, idx) => idx !== i) : base };
    });

  // Pemantauan absensi gabungan: semua karyawan aktif, tanpa saring cabang.
  const branchStaff = useMemo(() => staffAccounts.filter((staff) => staff.isActive !== false && staff.role !== 'OWNER' && staff.role !== 'SUPER_OWNER'), [staffAccounts]);

  // Muat jadwal per tanggal untuk bulan yang sedang ditampilkan di tabel absen.
  // Sumber utama: Jadwal Shift (staff_shift_assignments) semua cabang tempat
  // karyawan menjadi anggota; fallback: pengaturan karyawan (lihat shiftFor).
  const scheduleBranchIds = useMemo(() => {
    const ids = new Set<string>([currentBranch.id]);
    // Staf non-manajemen hanya boleh membaca jadwal cabang tempat ia anggota.
    const sourceStaff = canManage ? branchStaff : branchStaff.filter((staff) => staff.id === activeUser.id);
    for (const staff of sourceStaff) for (const id of staff.branchIds || []) ids.add(id);
    return [...ids].sort();
  }, [branchStaff, currentBranch.id, canManage, activeUser.id]);
  const scheduleBranchKey = scheduleBranchIds.join(',');

  useEffect(() => {
    if (!cloudReadiness.supabase || !['HISTORY', 'DISCIPLINE'].includes(tab) || !attendanceMonth) return undefined;
    let cancelled = false;
    const [year, monthNumber] = attendanceMonth.split('-').map(Number);
    if (!year || !monthNumber) return undefined;
    const lastDay = new Date(year, monthNumber, 0).getDate();
    const from = `${attendanceMonth}-01`;
    const to = `${attendanceMonth}-${String(lastDay).padStart(2, '0')}`;
    const branchIds = scheduleBranchIds;
    setScheduleLoadedMonth('');
    void Promise.all(branchIds.map((branchId) => loadSchedule({ branchId, from, to }).catch(() => null)))
      .then((results) => {
        if (cancelled) return;
        // Sebagian cabang bisa ditolak (di luar kewenangan manajer); pakai hasil
        // yang berhasil dan tetap anggap jadwal siap bila ada yang termuat.
        setScheduleAssignments(results.flatMap((result) => result?.assignments || []));
        if (results.some((result) => result !== null)) setScheduleLoadedMonth(attendanceMonth);
      })
      .catch(() => { if (!cancelled) setScheduleAssignments([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, attendanceMonth, scheduleBranchKey, currentBranch.id]);

  const assignmentByStaffDate = useMemo(() => {
    const map = new Map<string, ShiftAssignment[]>();
    for (const assignment of scheduleAssignments) {
      if (assignment.status === 'CANCELLED') continue;
      const key = `${assignment.user_id}|${assignment.work_date}`;
      const list = map.get(key) || [];
      list.push(assignment);
      map.set(key, list);
    }
    return map;
  }, [scheduleAssignments]);

  useEffect(() => {
    if (!cloudReadiness.supabase) return undefined;
    let cancelled = false;
    void listCloudBranches()
      .then((list) => { if (!cancelled) setBranchList(list); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const branchLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const branch of branchList) map.set(branch.id, branch.code || branch.name);
    map.set(currentBranch.id, currentBranch.code || currentBranch.name);
    return map;
  }, [branchList, currentBranch]);
  const branchNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const branch of branchList) map.set(branch.id, branch.name);
    map.set(currentBranch.id, currentBranch.name);
    return map;
  }, [branchList, currentBranch]);

  const { recordsByStaff, recordsByStaffAndDate, earliestTrackedDate } = useMemo(() => {
    const grouped = new Map<string, AttendanceRecord[]>();
    const byDate = new Map<string, Map<string, AttendanceRecord[]>>();
    let minDate = '9999-12-31';

    for (const record of attendanceRecords) {
      const dKey = cachedRecordDateKey(record);
      if (dKey < minDate) minDate = dKey;

      const rows = grouped.get(record.staffId);
      if (rows) rows.push(record);
      else grouped.set(record.staffId, [record]);

      let staffDates = byDate.get(record.staffId);
      if (!staffDates) {
        staffDates = new Map<string, AttendanceRecord[]>();
        byDate.set(record.staffId, staffDates);
      }
      const dayRows = staffDates.get(dKey);
      if (dayRows) dayRows.push(record);
      else staffDates.set(dKey, [record]);
    }

    // Urutkan bucket harian sekali saja di awal (bukan di setiap sel matriks).
    byDate.forEach((staffDates) => {
      staffDates.forEach((dayRows) => {
        if (dayRows.length > 1) {
          dayRows.sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp));
        }
      });
    });

    return {
      recordsByStaff: new Map(branchStaff.map((staff) => [staff.id, grouped.get(staff.id) || []])),
      recordsByStaffAndDate: byDate,
      earliestTrackedDate: minDate,
    };
  }, [branchStaff, attendanceRecords]);

  const visibleStaff = useMemo(
    () => (canManage ? branchStaff : branchStaff.filter((staff) => staff.id === activeUser.id)),
    [canManage, branchStaff, activeUser.id],
  );
  // Filter cabang opsional: default ALL = matriks gabungan semua cabang.
  const matrixVisibleStaff = useMemo(() => {
    if (matrixBranchFilter === 'ALL') return visibleStaff;
    const matched = new Set<string>();
    for (const staff of branchStaff) {
      if ((staff.branchIds || []).includes(matrixBranchFilter)) matched.add(staff.id);
    }
    for (const assignment of scheduleAssignments) {
      if (assignment.branch_id === matrixBranchFilter && assignment.status !== 'CANCELLED') matched.add(assignment.user_id);
    }
    for (const record of attendanceRecords) {
      if (record.branchId === matrixBranchFilter) matched.add(record.staffId);
    }
    return visibleStaff.filter((staff) => matched.has(staff.id));
  }, [matrixBranchFilter, visibleStaff, branchStaff, scheduleAssignments, attendanceRecords]);
  const rangeRecords = useMemo(() => {
    // Data rentang hanya dipakai tab Detail Absen; tab lain tidak perlu memfilter
    // ribuan record setiap kali panel dirender.
    if (tab !== 'HISTORY') return [];
    // Gunakan tanggal kalender (bukan UTC timestamp) saat menentukan rentang.
    const selected = new Date(`${attendanceDate}T00:00:00Z`);
    const weekStart = new Date(selected);
    weekStart.setUTCDate(selected.getUTCDate() - ((selected.getUTCDay() + 6) % 7));
    const weekEnd = new Date(weekStart);
    weekEnd.setUTCDate(weekStart.getUTCDate() + 7);
    const weekStartKey = weekStart.toISOString().slice(0, 10);
    const weekEndKey = weekEnd.toISOString().slice(0, 10);
    return attendanceRecords.filter((record) => {
      const recordDate = cachedRecordDateKey(record);
      if (attendanceRange === 'MONTH') return recordDate.slice(0, 7) === attendanceMonth;
      if (attendanceRange === 'DATE') return recordDate === attendanceDate;
      return recordDate >= weekStartKey && recordDate < weekEndKey;
    });
  }, [tab, attendanceDate, attendanceMonth, attendanceRange, attendanceRecords]);

  const monitoring = useMemo(() => {
    // Satu lintasan atas rangeRecords (sebelumnya filter+map diulang 3x).
    const presentStaff = new Set<string>();
    let late = 0;
    let lateMinutes = 0;
    for (const record of rangeRecords) {
      if (record.type !== 'CLOCK_IN') continue;
      presentStaff.add(record.staffId);
      if (record.status === 'LATE') {
        late += 1;
        lateMinutes += Math.max(0, record.minutesLate || 0);
      }
    }
    return {
      staff: visibleStaff.length,
      present: presentStaff.size,
      late,
      lateMinutes,
      pendingLeave: data.leaveRequests.filter((request) => request.status === 'PENDING').length,
    };
  }, [data.leaveRequests, rangeRecords, visibleStaff.length]);

  const matrixDays = useMemo(() => {
    const [year, month] = attendanceMonth.split('-').map(Number);
    return Array.from({ length: new Date(year, month, 0).getDate() }, (_, index) => index + 1);
  }, [attendanceMonth]);

  // Hari-dalam-minggu per tanggal dihitung sekali per bulan, bukan new Date()
  // untuk setiap sel (staff × hari) saat matriks dibangun.
  const dayOfWeekByDay = useMemo(() => {
    const [year, month] = attendanceMonth.split('-').map(Number);
    const map = new Map<number, number>();
    const totalDays = new Date(year, month, 0).getDate();
    for (let day = 1; day <= totalDays; day += 1) map.set(day, new Date(year, month - 1, day).getDay());
    return map;
  }, [attendanceMonth]);

  // ── Status harian & KPI ──────────────────────────────────────────────────────
  const todayKey = currentJakartaDate();
  const trackingStart = attendanceRecords.length ? earliestTrackedDate : todayKey;
  const approvedLeaves = useMemo(() => data.leaveRequests.filter((r) => r.status === 'APPROVED'), [data.leaveRequests]);
  const approvedLeavesByStaff = useMemo(() => {
    const map = new Map<string, typeof approvedLeaves>();
    for (const leaveItem of approvedLeaves) {
      const list = map.get(leaveItem.user_id);
      if (list) list.push(leaveItem);
      else map.set(leaveItem.user_id, [leaveItem]);
    }
    return map;
  }, [approvedLeaves]);
  const workingDaysConfig = data.hrConfig?.workingDays?.length ? data.hrConfig.workingDays : DEFAULT_HR_CONFIG.workingDays;

  type DayCode = 'PRESENT' | 'LATE' | 'OPEN' | 'LEAVE' | 'OFF' | 'ABSENT' | 'UPCOMING';
  const CELL_STYLE: Record<DayCode, { label: string; tone: string; title: string }> = useMemo(() => ({
    PRESENT: { label: 'H', tone: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/75', title: 'Hadir lengkap' },
    LATE: { label: 'T', tone: 'bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200/80', title: 'Terlambat' },
    OPEN: { label: 'IN', tone: 'bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-200/80', title: 'Sudah masuk, belum clock out' },
    LEAVE: { label: 'I', tone: 'bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-200/80', title: 'Izin/Cuti/Sakit (disetujui)' },
    OFF: { label: 'L', tone: 'bg-slate-100/80 text-slate-400', title: 'Hari libur' },
    ABSENT: { label: 'A', tone: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200/80', title: 'Alpha / tanpa keterangan' },
    UPCOMING: { label: '·', tone: 'bg-slate-50/70 text-slate-300', title: 'Belum berjalan' },
  }), []);

  const fmtMinOfDay = (m: number | null) => (m == null ? '—' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

  // Precompute Matriks 1 Bulan + KPI Kehadiran sekaligus dalam satu pass O(Staff × 31)
  // dengan lookup Map O(1), sehingga scroll vertikal halaman 100% bebas beban komputasi.
  const { matrixRows, staffKpis } = useMemo(() => {
    // Matriks & KPI hanya dirender di tab Detail Absen. Saat pengguna berada di
    // Jadwal Shift / Izin & Kasbon / Payroll, jangan buang waktu membangun 31
    // hari × N staff sel yang tidak dilihat.
    const matrixStaff = (tab === 'HISTORY' || tab === 'DISCIPLINE') ? matrixVisibleStaff : [];
    const branchShort = (branchId: string) => branchLabelById.get(branchId) || branchId.slice(0, 6).toUpperCase();

    type ShiftInfo = {
      label: string; startsAt: string; endsAt: string; hasTime: boolean;
      scheduledBranchIds: string[];
      shifts: Array<{ label: string; startsAt: string; endsAt: string; branchId: string }>;
    };
    /**
     * Jadwal shift seorang staf pada tanggal tertentu:
     * 1) assignment per tanggal (Jadwal Shift 067) — menang, termasuk OFF;
     * 2) fallback pengaturan karyawan (shiftStart/shiftEnd/workDays dari
     *    Manajemen Karyawan → staff_schedules) — otomatis tanpa input ulang.
     */
    const shiftFor = (staff: UserAccount, dateKey: string): ShiftInfo | null => {
      const explicit = assignmentByStaffDate.get(`${staff.id}|${dateKey}`) || [];
      if (explicit.length) {
        const active = explicit.filter((item) => item.status !== 'OFF');
        if (!active.length) return null;
        const shifts = active.map((item) => {
          const startsAt = String(item.starts_at || '').slice(0, 5);
          const endsAt = String(item.ends_at || '').slice(0, 5);
          return {
            label: item.label || shiftLabelFromTimes(startsAt, endsAt),
            startsAt,
            endsAt,
            branchId: item.branch_id,
          };
        });
        const first = shifts[0];
        return {
          label: first.label,
          startsAt: first.startsAt,
          endsAt: first.endsAt,
          hasTime: Boolean(first.startsAt && first.endsAt),
          scheduledBranchIds: [...new Set(shifts.map((shift) => shift.branchId))],
          shifts,
        };
      }
      const dow = dayOfWeekByDay.get(Number(dateKey.slice(-2))) ?? 0;
      const staffWorkDays = Array.isArray(staff.workDays) && staff.workDays.length ? staff.workDays : workingDaysConfig;
      if (!staffWorkDays.includes(dow)) return null;
      const startsAt = String(staff.shiftStart || '').slice(0, 5);
      const endsAt = String(staff.shiftEnd || '').slice(0, 5);
      // Abaikan id cabang lama/tak dikenal (mis. data lama) agar sel tidak
      // menampilkan kode acak; pakai cabang aktif sebagai fallback.
      const knownBranches = (staff.branchIds || []).filter((branchId) => branchLabelById.has(branchId));
      const scheduledBranchIds = knownBranches.length ? knownBranches : [currentBranch.id];
      return {
        label: startsAt ? shiftLabelFromTimes(startsAt, endsAt) : 'KERJA',
        startsAt,
        endsAt,
        hasTime: Boolean(startsAt && endsAt),
        scheduledBranchIds,
        shifts: [{
          label: startsAt ? shiftLabelFromTimes(startsAt, endsAt) : 'KERJA',
          startsAt, endsAt, branchId: scheduledBranchIds[0],
        }],
      };
    };

    const evalDay = (staff: UserAccount, dateKey: string): {
      code: DayCode; minutesLate: number; workMinutes: number; clockInMin: number | null; leaveType?: string;
      shiftText: string; shiftTitle: string; locationText: string; locationTitle: string;
    } => {
      const records = recordsByStaffAndDate.get(staff.id)?.get(dateKey) || [];
      // Lokasi aktual tempat karyawan clock-in/out (bisa beda dari lokasi jadwal
      // saat rolling); bila belum ada absensi gunakan lokasi jadwal.
      const attendedBranchIds = [...new Set(records
        .map((record) => record.branchId || '')
        .filter((branchId) => Boolean(branchId)))];
      const shift = shiftFor(staff, dateKey);
      const locationIds = attendedBranchIds.length ? attendedBranchIds : (shift?.scheduledBranchIds || []);
      const locationCodes = locationIds.map((branchId) => branchShort(branchId));
      const locationNames = locationIds.map((branchId) => branchNameById.get(branchId) || branchShort(branchId));
      const locationText = locationCodes.length
        ? locationCodes.length > 1
          ? `${locationCodes[0]}+${locationCodes.length - 1}`
          : locationCodes[0]
        : '';
      // Format ringkas: jam bulat "08:00" → "08" agar rentang muat satu baris.
      const compactTime = (value: string) => {
        const [hours, minutes] = String(value || '').split(':');
        if (!hours) return '';
        return minutes === '00' ? hours : `${hours}:${minutes}`;
      };
      const shiftText = shift?.hasTime ? `${compactTime(shift.startsAt)}–${compactTime(shift.endsAt)}` : '';
      const scheduledText = shift?.shifts?.length
        ? shift.shifts.map((item) => `${branchShort(item.branchId)} ${item.label} ${item.startsAt}–${item.endsAt}`.trim()).join('; ')
        : '';
      const attendedText = attendedBranchIds.length
        ? `Hadir di ${attendedBranchIds.map((id) => branchShort(id)).join(', ')}`
        : '';
      const shiftTitle = [
        scheduledText ? `Jadwal: ${scheduledText}` : 'Tidak ada jadwal shift',
        attendedText && attendedBranchIds.some((id) => !(shift?.scheduledBranchIds || []).includes(id)) ? attendedText : '',
      ].filter(Boolean).join(' · ');
      const locationTitle = locationNames.join(', ');
      const clockIns = records.filter((record) => record.type === 'CLOCK_IN');
      if (clockIns.length) {
        let openClockIn: AttendanceRecord | null = null;
        let workMinutes = 0;
        for (const record of records) {
          if (record.type === 'CLOCK_IN') {
            openClockIn = record;
          } else if (openClockIn) {
            workMinutes += Math.max(0, Math.round((+new Date(record.timestamp) - +new Date(openClockIn.timestamp)) / 60000));
            openClockIn = null;
          }
        }
        const firstClockIn = clockIns[0];
        const lateClockIns = clockIns.filter((record) => record.status === 'LATE');
        const minutesLate = lateClockIns.reduce((sum, record) => sum + Math.max(0, record.minutesLate || 0), 0);
        const clockInMin = cachedRecordClockMinute(firstClockIn);
        if (lateClockIns.length) return { code: 'LATE', minutesLate, workMinutes, clockInMin, shiftText, shiftTitle, locationText, locationTitle };
        if (openClockIn) return { code: 'OPEN', minutesLate: 0, workMinutes, clockInMin, shiftText, shiftTitle, locationText, locationTitle };
        return { code: 'PRESENT', minutesLate: 0, workMinutes, clockInMin, shiftText, shiftTitle, locationText, locationTitle };
      }
      const staffLeaves = approvedLeavesByStaff.get(staff.id);
      const matchedLeave = staffLeaves?.find((r) => r.start_date <= dateKey && dateKey <= r.end_date);
      if (matchedLeave) return { code: 'LEAVE', minutesLate: 0, workMinutes: 0, clockInMin: null, leaveType: matchedLeave.leave_type, shiftText, shiftTitle, locationText, locationTitle };
      if (!shift) return { code: 'OFF', minutesLate: 0, workMinutes: 0, clockInMin: null, shiftText: '', shiftTitle, locationText, locationTitle };
      if (dateKey >= todayKey) return { code: 'UPCOMING', minutesLate: 0, workMinutes: 0, clockInMin: null, shiftText, shiftTitle, locationText, locationTitle };
      const joinKey = staff.joinDate ? String(staff.joinDate).slice(0, 10) : '';
      if (dateKey < trackingStart || (joinKey && dateKey < joinKey)) return { code: 'UPCOMING', minutesLate: 0, workMinutes: 0, clockInMin: null, shiftText, shiftTitle, locationText, locationTitle };
      return { code: 'ABSENT', minutesLate: 0, workMinutes: 0, clockInMin: null, shiftText, shiftTitle, locationText, locationTitle };
    };

    const rows: Array<{
      staff: UserAccount;
      cells: Array<{ day: number; dateKey: string; label: string; tone: string; title: string; shiftText: string; locationText: string }>;
    }> = [];

    const kpis = matrixStaff.map((staff) => {
      let onTime = 0, late = 0, leaveDays = 0, absent = 0, offDays = 0, lateMinutes = 0, workMinutes = 0;
      const clockInMins: number[] = [];
      const cells = matrixDays.map((day) => {
        const dateKey = `${attendanceMonth}-${String(day).padStart(2, '0')}`;
        const s = evalDay(staff, dateKey);
        if (s.code === 'PRESENT') { onTime++; workMinutes += s.workMinutes; if (s.clockInMin != null) clockInMins.push(s.clockInMin); }
        else if (s.code === 'LATE') { late++; lateMinutes += s.minutesLate; workMinutes += s.workMinutes; if (s.clockInMin != null) clockInMins.push(s.clockInMin); }
        else if (s.code === 'OPEN') { onTime++; if (s.clockInMin != null) clockInMins.push(s.clockInMin); }
        else if (s.code === 'LEAVE') leaveDays++;
        else if (s.code === 'ABSENT') absent++;
        else if (s.code === 'OFF') offDays++;

        const base = CELL_STYLE[s.code];
        const baseTitle = s.code === 'LATE'
          ? `Terlambat ${s.minutesLate} menit`
          : s.code === 'LEAVE'
            ? `${s.leaveType || 'Izin'} (disetujui)`
            : base.title;
        const title = `${baseTitle} · ${s.shiftTitle}${s.locationTitle ? ` · Lokasi: ${s.locationTitle}` : ''}`;
        return { day, dateKey, label: base.label, tone: base.tone, title, shiftText: s.shiftText, locationText: s.locationText };
      });
      rows.push({ staff, cells });

      const present = onTime + late;
      const expected = present + absent;
      const attendanceRate = expected > 0 ? Math.round((present / expected) * 100) : 100;
      const punctuality = present > 0 ? Math.round((onTime / present) * 100) : 100;
      const avgClockIn = clockInMins.length ? Math.round(clockInMins.reduce((a, b) => a + b, 0) / clockInMins.length) : null;
      const status = performanceStatus(present, attendanceRate, punctuality, absent);
      return { staff, onTime, late, present, leaveDays, absent, offDays, lateMinutes, workHours: workMinutes / 60, attendanceRate, punctuality, avgClockIn, status };
    });

    return { matrixRows: rows, staffKpis: kpis };
  }, [tab, matrixVisibleStaff, matrixDays, dayOfWeekByDay, attendanceMonth, recordsByStaffAndDate, approvedLeavesByStaff, workingDaysConfig, todayKey, trackingStart, CELL_STYLE, assignmentByStaffDate, branchLabelById, branchNameById, currentBranch.id]);

  // Ringkasan per staff dihitung SEKALI dalam satu lintasan (bukan filter +
  // sort + find untuk tiap kartu pada setiap render). Kartu memakai lookup O(1).
  const staffSummaryById = useMemo(() => {
    const map = new Map<string, { presentCount: number; last?: AttendanceRecord }>();
    for (const record of rangeRecords) {
      const current = map.get(record.staffId) || { presentCount: 0 };
      if (record.type === 'CLOCK_IN') current.presentCount += 1;
      const previousLast = current.last;
      if (!previousLast || +new Date(record.timestamp) > +new Date(previousLast.timestamp)) {
        current.last = record;
      }
      map.set(record.staffId, current);
    }
    return map;
  }, [rangeRecords]);

  const kpiByStaffId = useMemo(
    () => new Map(staffKpis.map((kpi) => [kpi.staff.id, kpi])),
    [staffKpis],
  );
  const attendanceScoreByStaffId = useMemo(() => {
    const map = new Map<string, number>();
    staffKpis.forEach((kpi) => {
      const score = Math.max(0, Math.min(100, Math.round(100 - (kpi.absent * 15) - (kpi.late * 5))));
      map.set(kpi.staff.id, score);
    });
    return map;
  }, [staffKpis]);

  const saveHrPolicy = async () => {
    if (scopeAll) { onShowToast('Mode Konsolidasi', 'Pindah ke OUTLET INI untuk mengubah kebijakan HR.'); return; }
    // Jangan menimpa kebijakan yang sudah ada dengan draft default saat data
    // HR belum selesai dimuat.
    if (!data.hrConfig) { onShowToast('Data HR Belum Siap', 'Tunggu data HR selesai dimuat lalu coba lagi.'); return; }
    setLoading(true);
    try {
      await saveHrConfig({ branchId: currentBranch.id, ...hrConfigDraft });
      await refresh();
      onShowToast('Kebijakan HR Disimpan', 'Alasan izin, hari kerja, dan toleransi telat diperbarui untuk outlet ini.');
    } catch (err) { onShowToast('Konfigurasi Gagal', err instanceof Error ? err.message : 'Kebijakan HR tidak dapat disimpan.'); }
    finally { setLoading(false); }
  };

  const myActiveWarnings = useMemo(
    () => (data.disciplineWarnings || []).filter((warning) => warning.user_id === activeUser.id && warning.status === 'ACTIVE'),
    [data.disciplineWarnings, activeUser.id],
  );

  // Simpan aturan disiplin lewat kanal kebijakan HR yang sama (satu cabang HR).
  const saveDisciplineRules = async (nextRules: DisciplineRules) => {
    if (scopeAll) throw new Error('Pindah ke OUTLET INI untuk mengubah aturan disiplin.');
    if (!data.hrConfig) throw new Error('Data HR belum selesai dimuat. Tunggu sebentar lalu coba lagi.');
    const normalized = normalizeDisciplineRules(nextRules);
    await saveHrConfig({ branchId: currentBranch.id, ...hrConfigDraft, disciplineRules: normalized });
    setHrConfigDraft((current) => ({ ...current, disciplineRules: normalized }));
    await refresh();
  };

  const sendLeave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!leave.startDate || !leave.endDate || leave.reason.trim().length < 5) {
      onShowToast('Data Belum Lengkap', 'Pilih rentang tanggal dan isi keterangan minimal 5 karakter.');
      return;
    }
    if (leave.leaveType === 'SICK' && !attachment) {
      onShowToast('Bukti Sakit Diperlukan', 'Lampirkan foto surat/kondisi sakit agar izin bisa dipertanggungjawabkan.');
      return;
    }
    setLoading(true);
    try {
      let media: { publicId?: string; secureUrl?: string } = {};
      if (attachment) media = await uploadImage(attachment, 'leave', currentBranch.id);
      await submitLeave({ branchId: currentBranch.id, ...leave, attachmentPublicId: media.publicId, attachmentUrl: media.secureUrl });
      setLeave({ leaveType: 'SICK', startDate: '', endDate: '', reason: '' });
      setAttachment(null);
      await refresh();
      onShowToast('Pengajuan Terkirim', 'Izin masuk ke antrean persetujuan manajemen.');
    } catch (err) { onShowToast('Pengajuan Gagal', err instanceof Error ? err.message : 'Izin tidak dapat disimpan.'); }
    finally { setLoading(false); }
  };

  const decideLeave = async (id: string, status: 'APPROVED' | 'REJECTED') => {
    setLoading(true);
    try {
      await reviewLeave({ branchId: currentBranch.id, requestId: id, status });
      await refresh();
      onShowToast('Status Diperbarui', status === 'APPROVED' ? 'Izin disetujui.' : 'Izin ditolak.');
    } catch (err) { onShowToast('Tinjauan Gagal', err instanceof Error ? err.message : 'Status tidak dapat diperbarui.'); }
    finally { setLoading(false); }
  };

  const openPayroll = (staff: UserAccount) => {
    const saved = data.payrollProfiles.find((item) => item.user_id === staff.id);
    setPayrollStaff(staff);
    setPayroll({
      baseSalary: saved?.base_salary || 0,
      mealAllowance: saved?.meal_allowance || 0,
      transportAllowance: saved?.transport_allowance || 0,
      overtimeHourlyRate: saved?.overtime_hourly_rate || 0,
      lateDeductionPerMinute: saved?.late_deduction_per_minute || 0,
    });
  };

  const savePayroll = async () => {
    if (scopeAll) { onShowToast('Mode Konsolidasi', 'Pindah ke OUTLET INI untuk mengubah komponen payroll.'); return; }
    if (!payrollStaff) return;
    setLoading(true);
    try {
      await savePayrollProfile({ branchId: currentBranch.id, userId: payrollStaff.id, ...payroll });
      setPayrollStaff(null);
      await refresh();
      onShowToast('Payroll Disimpan', `Komponen payroll ${payrollStaff.name} diperbarui.`);
    } catch (err) { onShowToast('Payroll Gagal', err instanceof Error ? err.message : 'Payroll tidak dapat disimpan.'); }
    finally { setLoading(false); }
  };

  // ── Kasbon helpers ──────────────────────────────────────────────────────────

  const openKasbon = (staff: UserAccount) => {
    setKasbonStaff(staff);
    setKasbonAmount('');
    setKasbonReason('');
    const next = new Date();
    next.setMonth(next.getMonth() + 1);
    setKasbonMonth(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
  };

  const submitKasbon = async () => {
    if (scopeAll) { onShowToast('Mode Konsolidasi', 'Pindah ke OUTLET INI untuk mencatat kasbon.'); return; }
    if (!kasbonStaff || !kasbonAmount || Number(kasbonAmount) <= 0) {
      onShowToast('Data Tidak Lengkap', 'Isi nominal kasbon dan alasan.');
      return;
    }
    const profile = data.payrollProfiles.find((p) => p.user_id === kasbonStaff.id);
    if (profile?.base_salary && Number(kasbonAmount) > profile.base_salary * 0.5) {
      onShowToast('Melebihi Batas Kasbon', `Maksimal kasbon adalah Rp ${Math.round(profile.base_salary * 0.5).toLocaleString('id-ID')} (50% dari gaji pokok).`);
      return;
    }
    setLoading(true);
    try {
      await requestKasbon({
        branchId: currentBranch.id,
        userId: kasbonStaff.id,
        amount: Number(kasbonAmount),
        reason: kasbonReason.trim() || 'Kasbon',
        deductMonth: kasbonMonth,
      });
      setKasbonStaff(null);
      await refresh();
      onShowToast('Kasbon Diajukan', `Kasbon ${kasbonStaff.name} masuk antrean persetujuan.`);
    } catch (err) { onShowToast('Kasbon Gagal', err instanceof Error ? err.message : 'Kasbon tidak dapat disimpan.'); }
    finally { setLoading(false); }
  };

  // Kasbon yang diajukan karyawan sendiri dari layar absensi (bukan dari payroll).
  const [selfKasbon, setSelfKasbon] = useState({ amount: '', reason: '', month: '' });
  const ownKasbons = useMemo(
    () => (data.kasbonRecords || []).filter((k) => k.user_id === activeUser.id),
    [data.kasbonRecords, activeUser.id],
  );
  const defaultDeductMonth = () => {
    const next = new Date();
    next.setMonth(next.getMonth() + 1);
    return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
  };
  const sendSelfKasbon = async (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Math.round(Number(String(selfKasbon.amount).replace(/[^0-9]/g, '')));
    if (!amount || amount <= 0) { onShowToast('Nominal Belum Diisi', 'Isi nominal kasbon yang diajukan.'); return; }
    if (selfKasbon.reason.trim().length < 3) { onShowToast('Keterangan Belum Diisi', 'Tulis keperluan kasbon minimal 3 karakter.'); return; }
    setLoading(true);
    try {
      await requestKasbon({
        branchId: currentBranch.id,
        amount,
        reason: selfKasbon.reason.trim(),
        deductMonth: selfKasbon.month || defaultDeductMonth(),
      });
      setSelfKasbon({ amount: '', reason: '', month: '' });
      await refresh();
      onShowToast('Kasbon Diajukan', 'Pengajuan kasbon masuk ke antrean persetujuan owner.');
    } catch (err) { onShowToast('Kasbon Gagal', err instanceof Error ? err.message : 'Kasbon tidak dapat disimpan.'); }
    finally { setLoading(false); }
  };

  const approveKasbon = async (kasbon: KasbonRecord, status: 'APPROVED' | 'REJECTED') => {
    setLoading(true);
    try {
      await reviewKasbon({ branchId: currentBranch.id, kasbonId: kasbon.id, status });
      await refresh();
      onShowToast(status === 'APPROVED' ? 'Kasbon Disetujui' : 'Kasbon Ditolak', kasbon.staffName);
    } catch (err) { onShowToast('Gagal', err instanceof Error ? err.message : 'Operasi kasbon gagal.'); }
    finally { setLoading(false); }
  };

  // ── Payslip helpers ─────────────────────────────────────────────────────────

  const buildSlip = (staff: UserAccount, period: string) => {
    const snapshot = (data.payrollSnapshots || []).find((item) => item.user_id === staff.id && item.period === period);
    if (snapshot) {
      const [yr, mo] = period.split('-').map(Number);
      return {
        staffId: staff.id,
        staffName: snapshot.staff_name || staff.name,
        phone: staff.phone,
        period,
        periodLabel: new Date(yr, mo - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }),
        baseSalary: Number(snapshot.base_salary || 0),
        mealAllowance: Number(snapshot.meal_allowance || 0),
        transportAllowance: Number(snapshot.transport_allowance || 0),
        overtimeMinutes: Number(snapshot.overtime_minutes || 0),
        overtimePay: Number(snapshot.overtime_pay || 0),
        grossSalary: Number(snapshot.gross_salary || 0),
        bonus: Number(snapshot.manual_adjustment || 0),
        lateDeduction: Number(snapshot.late_deduction || 0),
        kasbonDeduction: Number(snapshot.kasbon_deduction || 0),
        totalDeduction: Number(snapshot.total_deduction || 0),
        netSalary: Number(snapshot.net_salary || 0),
        lateMinutes: Number(snapshot.late_minutes || 0),
        attendanceCount: Number(snapshot.attendance_count || 0),
        notes: 'Snapshot payroll tersimpan',
      };
    }
    const profile = data.payrollProfiles.find((p) => p.user_id === staff.id);
    if (!profile) return null;

    // Hitung menit terlambat dari attendance bulan terpilih
    const staffRecords = (recordsByStaff.get(staff.id) || []).filter((r) => {
      return cachedRecordDateKey(r).slice(0, 7) === period;
    });
    const lateMinutes = staffRecords
      .filter((r) => r.type === 'CLOCK_IN' && r.status === 'LATE')
      .reduce((sum, record) => sum + Math.max(0, record.minutesLate || 0), 0);
    const attendanceCount = new Set(staffRecords
      .filter((record) => record.type === 'CLOCK_IN')
      .map(cachedRecordDateKey)).size;

    // Kasbon yang dipotong bulan ini
    const kasbonDeduction = (data.kasbonRecords || [])
      .filter((k) => k.user_id === staff.id && k.deduct_month === period && k.status === 'APPROVED')
      .reduce((s, k) => s + k.amount, 0);

    // Bonus manual periode ini (reward)
    const bonus = (data.payrollAdjustments || [])
      .find((a) => a.user_id === staff.id && a.period === period)?.bonus || 0;

    return calculatePayslip({
      profile,
      staffId: staff.id,
      staffName: staff.name,
      phone: staff.phone,
      period,
      lateMinutes,
      attendanceCount,
      kasbonDeduction,
      bonus,
      overtimeMinutes: 0,
      overtimePay: 0,
      notes: 'Draft: lembur & penalty bertingkat dihitung akurat saat periode difinalisasi',
    });
  };

  const payrollPeriod = (data.payrollPeriods || []).find((item) => item.period === slipPeriod);
  const payrollPeriodStatus = payrollPeriod?.status || 'DRAFT';

  const finalizePeriod = async () => {
    if (scopeAll) { onShowToast('Mode Konsolidasi', 'Finalisasi payroll dilakukan per cabang. Pindah ke OUTLET INI.'); return; }
    if (!window.confirm(`Finalisasi payroll ${slipPeriod}? Snapshot gaji akan dihitung dari data absensi dan kasbon saat ini.`)) return;
    setLoading(true);
    try {
      await finalizePayrollPeriod({ branchId: currentBranch.id, period: slipPeriod });
      await refresh();
      onShowToast('Payroll Difinalisasi', `Snapshot payroll ${slipPeriod} sudah dibuat.`);
    } catch (err) { onShowToast('Finalisasi Gagal', err instanceof Error ? err.message : 'Payroll tidak dapat difinalisasi.'); }
    finally { setLoading(false); }
  };

  const markPeriodPaid = async () => {
    if (!window.confirm(`Tandai payroll ${slipPeriod} sudah dibayar? Kasbon hanya ditandai terpotong jika nominalnya cocok dengan snapshot final.`)) return;
    setLoading(true);
    try {
      const result = await markPayrollPaid({ branchId: currentBranch.id, period: slipPeriod });
      await refresh();
      if (result.kasbonUpdateFailed || result.unmatchedKasbonStaffCount > 0) {
        onShowToast('Payroll Dibayar · Periksa Kasbon', `Periode ${slipPeriod} sudah PAID. ${result.unmatchedKasbonStaffCount || 0} karyawan memiliki kasbon yang tidak cocok dengan snapshot; status kasbon tidak otomatis diubah.`);
      } else {
        onShowToast('Payroll Dibayar', `Periode ${slipPeriod} ditandai PAID.`);
      }
    } catch (err) { onShowToast('Update Gagal', err instanceof Error ? err.message : 'Status payroll tidak dapat diperbarui.'); }
    finally { setLoading(false); }
  };

  const lockPeriod = async () => {
    if (!window.confirm(`Kunci payroll ${slipPeriod}? Setelah dikunci snapshot tidak boleh dihitung ulang.`)) return;
    setLoading(true);
    try {
      await lockPayrollPeriod({ branchId: currentBranch.id, period: slipPeriod });
      await refresh();
      onShowToast('Payroll Dikunci', `Periode ${slipPeriod} sudah LOCKED dan menjadi histori tetap.`);
    } catch (err) { onShowToast('Penguncian Gagal', err instanceof Error ? err.message : 'Payroll tidak dapat dikunci.'); }
    finally { setLoading(false); }
  };

  const periodSnapshots = useMemo(
    () => (data.payrollSnapshots || []).filter((s) => s.period === slipPeriod),
    [data.payrollSnapshots, slipPeriod],
  );
  const periodNetTotal = useMemo(
    () => periodSnapshots.reduce((sum, s) => sum + Number(s.net_salary || 0), 0),
    [periodSnapshots],
  );
  const periodOtherPenaltiesTotal = useMemo(
    () => (data.penalties || [])
      .filter((p) => p.period === slipPeriod && p.status === 'ACTIVE')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0),
    [data.penalties, slipPeriod],
  );
  const isPayrollPostedToJournal = useMemo(
    () => (data.postedPayrollPeriods || []).includes(slipPeriod),
    [data.postedPayrollPeriods, slipPeriod],
  );

  const postPayrollToJournal = async () => {
    if (!periodSnapshots.length || periodNetTotal <= 0) {
      onShowToast('Belum Difinalisasi', `Klik "Finalisasi periode" dulu untuk ${slipPeriod} sebelum posting ke Jurnal Keuangan.`);
      return;
    }
    const [yr, mo] = slipPeriod.split('-').map(Number);
    const monthLabel = new Date(yr, mo - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    const entryDate = new Date(Date.UTC(yr, mo, 0)).toISOString().slice(0, 10);
    if (!window.confirm(`Posting Gaji ${monthLabel} (${periodSnapshots.length} staff · ${money(periodNetTotal)}) ke Jurnal Keuangan?\n\nDebit 6-1000 Beban Gaji: ${money(periodNetTotal)}\nKredit 1-1000 Kas: ${money(periodNetTotal)}`)) return;
    setPostingJournal(true);
    try {
      const targetBranchId = periodSnapshots[0]?.branch_id || currentBranch.id;
      await createJournalEntry({
        branchId: targetBranchId,
        entryDate,
        description: `Gaji ${monthLabel} (${periodSnapshots.length} staff)`,
        reference: `PAYROLL-${slipPeriod}`,
        source: 'PAYROLL',
        sourceId: `PAYROLL:${slipPeriod}`,
        lines: [
          { code: '6-1000', debit: periodNetTotal, credit: 0, memo: `Beban Gaji ${monthLabel}` },
          { code: '1-1000', debit: 0, credit: periodNetTotal, memo: `Pembayaran Gaji ${monthLabel}` },
        ],
      });
      await refresh();
      onShowToast('Gaji Diposting ke Jurnal', `Beban Gaji ${monthLabel} (${money(periodNetTotal)}) tercatat di Jurnal Umum.`);
    } catch (err) {
      onShowToast('Gagal Posting Jurnal', err instanceof Error ? err.message : 'Pastikan COA Beban Gaji (6-1000) & Kas (1-1000) tersedia.');
    } finally {
      setPostingJournal(false);
    }
  };

  const visibleLeaves = canManage ? data.leaveRequests : data.leaveRequests.filter((item) => item.user_id === activeUser.id);
  const detailRecords = useMemo(
    () => (detailStaff
      ? (recordsByStaff.get(detailStaff.id) || [])
        .filter((record) => !detailDateKey || cachedRecordDateKey(record) === detailDateKey)
        .slice()
        .sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp))
      : []),
    [detailStaff, detailDateKey, recordsByStaff],
  );

  return (
    <section className={hideInnerTabs ? 'space-y-5' : 'ui-panel mt-5 p-4 md:mt-6 md:p-6'}>
      {!hideInnerTabs && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-extrabold tracking-tight text-[var(--text-primary)]">Kehadiran & HR</h2>
              {canManage && (
                <span className="rounded-full border border-[var(--primary-border)] bg-[var(--primary-soft)] px-2.5 py-0.5 text-[10px] font-extrabold text-[var(--primary-text)]">Semua cabang</span>
              )}
            </div>
            <p className="mt-0.5 text-xs font-medium text-[var(--text-secondary)]">Riwayat matriks, izin, kasbon, dan penggajian terintegrasi dalam satu workspace.</p>
          </div>
          <div className="flex flex-wrap rounded-full border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-1 text-[11px] font-bold">
            <button type="button" onClick={() => setTab('HISTORY')} className={`rounded-full px-3.5 py-1.5 transition-colors cursor-pointer ${tab === 'HISTORY' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>Detail Absen</button>
            {canManage && <button type="button" onClick={() => setTab('SCHEDULE')} className={`rounded-full px-3.5 py-1.5 transition-colors cursor-pointer ${tab === 'SCHEDULE' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>Jadwal Shift</button>}
            <button type="button" onClick={() => setTab('LEAVE')} className={`rounded-full px-3.5 py-1.5 transition-colors cursor-pointer ${tab === 'LEAVE' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>Izin & Kasbon</button>
            {canManage && <button type="button" onClick={() => setTab('PAYROLL')} className={`rounded-full px-3.5 py-1.5 transition-colors cursor-pointer ${tab === 'PAYROLL' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>Payroll</button>}
            <button type="button" onClick={() => setTab('DISCIPLINE')} className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-colors cursor-pointer ${tab === 'DISCIPLINE' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>
              {canManage ? 'KPI, Budaya & Penalti' : 'Kinerja & Disiplin Saya'}
              {myActiveWarnings.length > 0 && <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-black ${tab === 'DISCIPLINE' ? 'bg-white/20 text-white' : 'bg-rose-600 text-white'}`}>{myActiveWarnings.length}</span>}
            </button>
          </div>
        </div>
      )}
      {error && <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-800">{error}</div>}

      {myActiveWarnings.length > 0 && tab !== 'DISCIPLINE' && (
        <button
          type="button"
          onClick={() => setTab('DISCIPLINE')}
          className="mb-5 flex w-full flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-left transition-colors hover:bg-rose-100"
        >
          <span className="flex min-w-0 items-center gap-2 text-[11.5px] font-black text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            Anda memiliki {myActiveWarnings.length} peringatan disiplin aktif — baca dan konfirmasi.
          </span>
          <span className="text-[10px] font-black text-rose-700 underline">Buka Disiplin</span>
        </button>
      )}

      {tab === 'DISCIPLINE' && (
        <div className="space-y-6">
          <PerformanceCulturePenaltyPanel
            staffAccounts={staffAccounts}
            currentBranch={currentBranch}
            canManage={canManage}
            period={attendanceMonth}
            onPeriodChange={setAttendanceMonth}
            penaltyCatalog={data.hrConfig?.penaltyCatalog}
            penalties={data.penalties || []}
            performanceReviews={data.performanceReviews || []}
            penaltiesReady={data.penaltiesTableReady !== false}
            performanceReady={data.performanceTableReady !== false}
            attendanceScoreByStaffId={attendanceScoreByStaffId}
            onRefresh={() => refresh()}
            onShowToast={onShowToast}
          />
          <DisciplinePanel
            activeUser={activeUser}
            staffAccounts={staffAccounts}
            attendanceRecords={attendanceRecords}
            leaveRequests={data.leaveRequests}
            warnings={data.disciplineWarnings || []}
            disciplineReady={data.disciplineTableReady !== false}
            rules={data.hrConfig?.disciplineRules || DEFAULT_DISCIPLINE_RULES}
            workingDays={data.hrConfig?.workingDays?.length ? data.hrConfig.workingDays : hrConfigDraft.workingDays}
            canManage={canManage}
            currentBranch={currentBranch}
            scheduleAssignments={scheduleAssignments}
            scheduleReady={scheduleLoadedMonth === attendanceMonth}
            onSaveRules={saveDisciplineRules}
            onRefresh={() => refresh()}
            onShowToast={onShowToast}
          />
        </div>
      )}

      {tab === 'SCHEDULE' && canManage && (
        <>
          <ShiftSchedulePanel
            branchId={currentBranch.id}
            branchName={currentBranch.name}
            canManage={canManage}
            onShowToast={onShowToast}
          />
          <AttendanceLocationsPanel
            branchId={currentBranch.id}
            branchName={currentBranch.name}
            staffAccounts={staffAccounts}
            onShowToast={onShowToast}
          />
        </>
      )}

      {tab === 'HISTORY' && <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-secondary)]/75 px-4 py-3.5">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-tertiary)]">Periode Monitoring</p>
            <h3 className="mt-0.5 text-sm font-extrabold text-[var(--text-primary)]">Matriks Kehadiran · Semua Cabang</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-full border border-[var(--panel-border)] bg-white p-1 text-[11px] font-bold">
              {(['MONTH', 'WEEK', 'DATE'] as const).map((range) => <button key={range} type="button" onClick={() => setAttendanceRange(range)} className={`rounded-full px-3 py-1.5 transition-colors cursor-pointer ${attendanceRange === range ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'}`}>{range === 'MONTH' ? 'Bulan' : range === 'WEEK' ? 'Minggu' : 'Tanggal'}</button>)}
            </div>
            {attendanceRange === 'MONTH'
              ? <input type="month" value={attendanceMonth} onChange={(event) => setAttendanceMonth(event.target.value)} className="ui-input !min-h-9 !rounded-full !bg-white w-auto text-xs font-semibold" />
              : <input type="date" value={attendanceDate} onChange={(event) => setAttendanceDate(event.target.value)} className="ui-input !min-h-9 !rounded-full !bg-white w-auto text-xs font-semibold" />}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {[
            { label: 'Staff aktif', value: monitoring.staff, icon: Users, tone: 'bg-emerald-50 text-emerald-700' },
            { label: 'Hadir periode', value: monitoring.present, icon: CalendarDays, tone: 'bg-sky-50 text-sky-700' },
            { label: 'Kejadian telat', value: monitoring.late, icon: Clock3, tone: 'bg-amber-50 text-amber-700' },
            { label: 'Total menit telat', value: monitoring.lateMinutes, icon: Clock3, tone: 'bg-orange-50 text-orange-700' },
            { label: 'Izin menunggu', value: monitoring.pendingLeave, icon: AlertTriangle, tone: 'bg-rose-50 text-rose-700' },
          ].map((metric) => (
            <div key={metric.label} className="ui-card flex items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">{metric.label}</p>
                <p className="mt-1.5 text-2xl font-extrabold tracking-tight tabular-nums text-[var(--text-primary)]">{metric.value}</p>
              </div>
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${metric.tone}`}>
                <metric.icon className="h-4.5 w-4.5" />
              </div>
            </div>
          ))}
        </div>

        {attendanceRange === 'MONTH' && (
          <div className="ui-worksheet-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--panel-border)] px-4 py-3.5">
              <div>
                <h3 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Worksheet Matriks 1 Bulan
                  <span className="ml-1.5 text-[10px] font-black uppercase tracking-wider text-[var(--primary-hover)]">
                    {matrixBranchFilter === 'ALL' ? '· Gabungan Semua Cabang' : `· ${branchLabelById.get(matrixBranchFilter) || 'Cabang'}`}
                  </span>
                </h3>
                <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                  <span><b className="text-emerald-600">H</b> Hadir</span>
                  <span><b className="text-amber-600">T</b> Telat</span>
                  <span><b className="text-sky-600">IN</b> Belum clock-out</span>
                  <span><b className="text-violet-600">I</b> Izin/Sakit</span>
                  <span><b className="text-slate-400">L</b> Libur</span>
                  <span><b className="text-rose-600">A</b> Alpha</span>
                  <span className="text-[var(--text-tertiary)]">baris kecil di bawah status: <b>kode cabang</b> (lokasi jadwal/absen) lalu <b>jam shift</b></span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wide text-[var(--text-tertiary)]">
                  Cabang
                  <select
                    value={matrixBranchFilter}
                    onChange={(event) => setMatrixBranchFilter(event.target.value)}
                    className="ui-input h-8 w-auto text-[11px] font-bold"
                    title="Gabungan semua cabang (default) atau saring satu cabang"
                  >
                    <option value="ALL">Semua Cabang (gabungan)</option>
                    {branchList.map((branch) => (
                      <option key={branch.id} value={branch.id}>{branch.code || branch.name}{branch.code && branch.name && branch.name !== branch.code ? ` · ${branch.name}` : ''}</option>
                    ))}
                    {!branchList.some((branch) => branch.id === currentBranch.id) && (
                      <option value={currentBranch.id}>{currentBranch.code || currentBranch.name}</option>
                    )}
                  </select>
                </label>
                <span className="rounded-full border border-[var(--panel-border)] bg-[var(--surface-secondary)] px-3 py-1 text-[11px] font-bold tabular-nums text-[var(--text-secondary)]">{attendanceMonth}</span>
              </div>
            </div>
            <div className="ui-worksheet-scroll">
              <table className="ui-worksheet text-[10.5px]">
                <thead>
                  <tr>
                    <th className="ui-sticky-col min-w-44 px-3.5 py-2.5 text-left">Karyawan</th>
                    {matrixDays.map((day) => {
                      const isToday = `${attendanceMonth}-${String(day).padStart(2, '0')}` === todayKey;
                      return (
                        <th key={day} className={`h-10 w-11 text-center font-bold ${isToday ? 'text-[var(--primary-text)]' : ''}`}>
                          <span className={isToday ? 'inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary)] text-[10px] font-black text-white' : ''}>
                            {day}
                          </span>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {matrixRows.map(({ staff, cells }) => (
                    <tr key={staff.id}>
                      <td className="ui-sticky-col px-3.5 py-2">
                        <button type="button" onClick={() => openStaffDetail(staff)} className="text-left cursor-pointer group">
                          <span className="block max-w-36 truncate font-bold text-[var(--text-primary)] group-hover:text-[var(--primary)]">{staff.name}</span>
                          <span className="text-[9.5px] font-semibold text-[var(--text-tertiary)]">{staff.role}</span>
                        </button>
                      </td>
                      {cells.map((cell) => (
                        <td key={cell.day} className="px-1 py-1.5 text-center align-top">
                          <button
                            type="button"
                            onClick={() => openStaffDetail(staff, cell.dateKey)}
                            title={`${cell.title} · klik untuk detail & selfie`}
                            aria-label={`${staff.name} tanggal ${cell.day}: ${cell.title}`}
                            className={`ui-matrix-cell ${cell.tone}`}
                          >
                            {cell.label}
                          </button>
                          {cell.locationText && (
                            <span className="mx-auto mt-1 block w-fit max-w-[52px] truncate whitespace-nowrap rounded-md bg-[var(--primary-soft)] px-1.5 py-[2px] text-[8px] font-black leading-none text-[var(--primary-text)]">
                              {cell.locationText}
                            </span>
                          )}
                          {cell.shiftText && (
                            <span className="mt-0.5 block whitespace-nowrap text-[8px] font-bold leading-none tabular-nums text-[var(--text-secondary)]">
                              {cell.shiftText}
                            </span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ── Tabel KPI Kehadiran per Staff (bulan matriks) ── */}
        <div className="ui-worksheet-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--panel-border)] px-4 py-3.5">
            <div>
              <h3 className="text-sm font-extrabold text-[var(--text-primary)]">Worksheet KPI Kehadiran Staff</h3>
              <p className="mt-0.5 text-[11px] font-medium text-[var(--text-secondary)]">Ringkasan kinerja kehadiran bulan {attendanceMonth}. Kehadiran% = hadir ÷ hari kerja terlewat (izin dikecualikan).</p>
            </div>
          </div>
          <div className="ui-worksheet-scroll">
            <table className="ui-worksheet text-[11.5px]">
              <thead>
                <tr className="uppercase tracking-wider">
                  <th className="ui-sticky-col min-w-44 px-3.5 py-2.5 text-left">Karyawan</th>
                  <th className="px-3 py-2.5 text-center">Hadir</th>
                  <th className="px-3 py-2.5 text-center">Telat</th>
                  <th className="px-3 py-2.5 text-center">Izin</th>
                  <th className="px-3 py-2.5 text-center">Alpha</th>
                  <th className="px-3 py-2.5 text-center">Kehadiran</th>
                  <th className="px-3 py-2.5 text-center">Tepat Waktu</th>
                  <th className="px-3 py-2.5 text-center">Rata² Masuk</th>
                  <th className="px-3 py-2.5 text-center">Jam Kerja</th>
                  <th className="px-3 py-2.5 text-center">Menit Telat</th>
                  <th className="px-3 py-2.5 text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {staffKpis.map((k) => {
                  const rateTone = k.attendanceRate >= 90 ? 'text-emerald-600' : k.attendanceRate >= 75 ? 'text-amber-600' : 'text-rose-600';
                  const punctTone = k.punctuality >= 90 ? 'text-emerald-600' : k.punctuality >= 75 ? 'text-amber-600' : 'text-rose-600';
                  return (
                    <tr key={k.staff.id}>
                      <td className="ui-sticky-col px-3.5 py-2.5">
                        <button type="button" onClick={() => setDetailStaff(k.staff)} className="text-left cursor-pointer group">
                          <span className="block max-w-36 truncate font-bold text-[var(--text-primary)] group-hover:text-[var(--primary)]">{k.staff.name}</span>
                          <span className="text-[9.5px] font-semibold text-[var(--text-tertiary)]">{k.staff.role}</span>
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-center font-bold text-emerald-600">{k.onTime}</td>
                      <td className="px-3 py-2.5 text-center font-bold text-amber-600">{k.late}</td>
                      <td className="px-3 py-2.5 text-center font-bold text-violet-600">{k.leaveDays}</td>
                      <td className="px-3 py-2.5 text-center font-bold text-rose-600">{k.absent}</td>
                      <td className={`px-3 py-2.5 text-center font-extrabold ${rateTone}`}>{k.attendanceRate}%</td>
                      <td className={`px-3 py-2.5 text-center font-extrabold ${punctTone}`}>{k.punctuality}%</td>
                      <td className="px-3 py-2.5 text-center font-mono text-slate-600">{fmtMinOfDay(k.avgClockIn)}</td>
                      <td className="px-3 py-2.5 text-center font-mono text-slate-600">{k.workHours > 0 ? `${k.workHours.toFixed(1)} j` : '—'}</td>
                      <td className="px-3 py-2.5 text-center font-mono text-slate-600">{k.lateMinutes}</td>
                      <td className="px-3 py-2.5 text-center"><span className={`inline-block rounded-full px-2.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-wider ${k.status.tone}`}>{k.status.label}</span></td>
                    </tr>
                  );
                })}
                {staffKpis.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-[var(--text-tertiary)]">Belum ada data staff.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visibleStaff.map((staff) => {
            const summary = staffSummaryById.get(staff.id);
            const last = summary?.last;
            const kpi = kpiByStaffId.get(staff.id);
            return <button key={staff.id} type="button" onClick={() => setDetailStaff(staff)} className="ui-card ui-card-interactive flex items-center gap-3 p-4 text-left"><div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] font-extrabold text-[var(--primary-text)]">{staff.name.slice(0, 2).toUpperCase()}</div><div className="min-w-0 flex-1"><div className="flex items-center gap-1.5"><p className="truncate text-sm font-bold text-[var(--text-primary)]">{staff.name}</p>{kpi && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[8.5px] font-extrabold uppercase tracking-wider ${kpi.status.tone}`}>{kpi.status.label}</span>}</div><p className="mt-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">{staff.role} · {summary?.presentCount || 0} hari hadir</p><p className={`mt-1 truncate text-[11px] font-semibold ${last ? 'text-[var(--primary-text)]' : 'text-[var(--text-tertiary)]'}`}>{last ? `${last.type.replace('_', ' ')} · ${new Date(last.timestamp).toLocaleString('id-ID')}` : 'Belum ada presensi pada periode'}</p></div><ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-tertiary)]" /></button>;
          })}
        </div>
      </div>}

      {tab === 'LEAVE' && <div className="grid gap-5 lg:grid-cols-[minmax(280px,420px)_1fr]">
        <form onSubmit={sendLeave} className="space-y-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4">
          <div className="flex items-center gap-2"><CalendarDays className="h-5 w-5 text-[var(--primary-hover)]"/><h3 className="text-sm font-bold">Pengajuan Izin Tidak Masuk</h3></div>
          <select value={leave.leaveType} onChange={(e) => setLeave({ ...leave, leaveType: e.target.value })} className="w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs font-bold">{(data.hrConfig?.leaveReasons || DEFAULT_HR_CONFIG.leaveReasons).filter((reason) => reason.enabled).map((reason) => <option key={reason.code} value={reason.code}>{reason.label}{reason.paid ? '' : ' (tidak dibayar)'}</option>)}</select>
          <div className="grid grid-cols-2 gap-2"><label className="text-[11px] font-bold text-slate-500">MULAI<input type="date" value={leave.startDate} onChange={(e) => setLeave({ ...leave, startDate: e.target.value })} className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs"/></label><label className="text-[11px] font-bold text-slate-500">SAMPAI<input type="date" value={leave.endDate} min={leave.startDate} onChange={(e) => setLeave({ ...leave, endDate: e.target.value })} className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs"/></label></div>
          <textarea value={leave.reason} onChange={(e) => setLeave({ ...leave, reason: e.target.value })} maxLength={500} placeholder="Keterangan izin..." className="min-h-24 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs"/>
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--brand-200)] bg-[var(--brand-50)] p-3 text-xs font-bold text-[var(--primary-text)]"><Paperclip className="h-4 w-4"/>{attachment ? attachment.name : leave.leaveType === 'SICK' ? 'Lampirkan bukti sakit (wajib)' : 'Lampirkan surat / bukti (opsional)'}<input type="file" accept="image/*" className="hidden" onChange={(e) => setAttachment(e.target.files?.[0] || null)}/></label>
          <button disabled={loading} className="w-full rounded-xl bg-[var(--primary)] p-3 text-xs font-bold text-white disabled:opacity-50">KIRIM PENGAJUAN</button>
        </form>
        <div className="space-y-2"><h3 className="mb-3 text-sm font-bold">{canManage ? 'Antrean Izin Staff · Semua Cabang' : 'Riwayat Pengajuan Saya'}</h3>{visibleLeaves.length === 0 ? <p className="rounded-2xl bg-[var(--surface-secondary)] p-8 text-center text-xs font-bold text-slate-400">Belum ada pengajuan izin.</p> : visibleLeaves.map((item) => <div key={item.id} className="rounded-2xl border border-[var(--panel-border)] p-4"><div className="flex flex-wrap justify-between gap-2"><div><p className="text-sm font-bold">{item.staffName}</p><p className="text-[11px] font-bold text-slate-500">{item.leave_type} - {item.start_date} s/d {item.end_date}{item.branchName ? ` · ${item.branchName}` : ''}</p></div><span className={`h-fit rounded-full px-2.5 py-1 text-[11px] font-bold ${item.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700' : item.status === 'REJECTED' ? 'bg-rose-100 text-rose-700' : 'bg-[var(--brand-100)] text-[var(--primary-text)]'}`}>{item.status}</span></div><p className="mt-2 text-xs text-slate-600">{item.reason}</p>{item.attachment_url && <a href={item.attachment_url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-[var(--primary-hover)]"><FileCheck2 className="h-3 w-3"/>Lihat lampiran</a>}{canManage && item.status === 'PENDING' && <div className="mt-3 flex gap-2"><button onClick={() => void decideLeave(item.id, 'APPROVED')} className="rounded-lg bg-[var(--primary)] px-3 py-2 text-[11px] font-bold text-white">SETUJUI</button><button onClick={() => void decideLeave(item.id, 'REJECTED')} className="rounded-lg border border-rose-200 px-3 py-2 text-[11px] font-bold text-rose-600">TOLAK</button></div>}</div>)}</div>
        <form onSubmit={sendSelfKasbon} className="space-y-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4">
          <div className="flex items-center gap-2"><WalletCards className="h-5 w-5 text-[var(--primary-hover)]"/><h3 className="text-sm font-bold">Pengajuan Kasbon</h3></div>
          <label className="block text-[11px] font-bold text-slate-500">NOMINAL (Rp)
            <input inputMode="numeric" value={selfKasbon.amount ? Number(selfKasbon.amount).toLocaleString('id-ID') : ''} onChange={(e) => setSelfKasbon({ ...selfKasbon, amount: e.target.value.replace(/[^0-9]/g, '').slice(0, 9) })} placeholder="500.000" className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-sm font-bold tabular-nums"/>
          </label>
          <label className="block text-[11px] font-bold text-slate-500">KEPERLUAN
            <input value={selfKasbon.reason} onChange={(e) => setSelfKasbon({ ...selfKasbon, reason: e.target.value.slice(0, 200) })} placeholder="Keperluan mendesak..." className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs"/>
          </label>
          <label className="block text-[11px] font-bold text-slate-500">DIPOTONG DARI GAJI BULAN
            <input type="month" value={selfKasbon.month || defaultDeductMonth()} onChange={(e) => setSelfKasbon({ ...selfKasbon, month: e.target.value })} className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-3 text-xs"/>
          </label>
          <p className="text-[11px] font-semibold leading-relaxed text-slate-500">Maksimal 50% gaji pokok. Setelah disetujui, kasbon otomatis dipotong dari slip gaji bulan yang dipilih.</p>
          <button disabled={loading} className="w-full rounded-xl bg-[var(--primary)] p-3 text-xs font-bold text-white disabled:opacity-50">AJUKAN KASBON</button>
        </form>
        <div className="space-y-2">
          <h3 className="mb-3 text-sm font-bold">{canManage ? 'Kasbon Saya' : 'Riwayat Kasbon Saya'}</h3>
          {ownKasbons.length === 0
            ? <p className="rounded-2xl bg-[var(--surface-secondary)] p-8 text-center text-xs font-bold text-slate-400">Belum ada pengajuan kasbon.</p>
            : ownKasbons.map((k) => (
              <div key={k.id} className="flex items-start justify-between gap-3 rounded-2xl border border-[var(--panel-border)] p-4">
                <div className="min-w-0">
                  <p className="text-sm font-bold tabular-nums">Rp {Number(k.amount).toLocaleString('id-ID')}</p>
                  <p className="mt-0.5 text-[11px] font-bold text-slate-500">Potong {k.deduct_month || '-'}{k.branchName ? ` · ${k.branchName}` : ''}</p>
                  {k.reason && <p className="mt-1.5 text-xs text-slate-600">{k.reason}</p>}
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold ${k.status === 'APPROVED' || k.status === 'PAID' ? 'bg-emerald-100 text-emerald-700' : k.status === 'REJECTED' ? 'bg-rose-100 text-rose-700' : 'bg-[var(--brand-100)] text-[var(--primary-text)]'}`}>{k.status === 'PENDING' ? 'MENUNGGU' : k.status === 'APPROVED' ? 'DISETUJUI' : k.status === 'REJECTED' ? 'DITOLAK' : k.status === 'PAID' ? 'DIPOTONG' : k.status}</span>
              </div>
            ))}
        </div>
      </div>}

      {tab === 'PAYROLL' && canManage && (
        <div className="space-y-6">


          <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 md:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary-hover)]"><Settings2 className="h-4 w-4" /></span><div><h3 className="text-sm font-bold">Kebijakan HR · Semua Cabang</h3><p className="mt-1 text-[10px] font-semibold text-slate-400">Ditampilkan kepada karyawan dan dipakai untuk kalkulasi payroll.</p></div></div>
              <button type="button" onClick={() => void saveHrPolicy()} disabled={loading} className="ui-button ui-button-primary gap-2"><Save className="h-3.5 w-3.5" /> Simpan kebijakan</button>
            </div>
            <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_320px]">
              <div><p className="ui-form-label mb-2">Alasan tidak masuk yang tersedia</p><div className="grid gap-2 sm:grid-cols-2">{hrConfigDraft.leaveReasons.map((reason, index) => <div key={reason.code} className="rounded-xl border border-[var(--panel-border)] bg-white p-3"><div className="flex items-center gap-2"><input value={reason.label} maxLength={40} onChange={(event) => setHrConfigDraft((current) => ({ ...current, leaveReasons: current.leaveReasons.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item) }))} className="ui-input min-w-0 flex-1 text-xs font-bold" /><label className="flex items-center gap-1 text-[9px] font-bold text-slate-500"><input type="checkbox" checked={reason.enabled} onChange={(event) => setHrConfigDraft((current) => ({ ...current, leaveReasons: current.leaveReasons.map((item, itemIndex) => itemIndex === index ? { ...item, enabled: event.target.checked } : item) }))} /> Aktif</label></div><label className="mt-2 flex items-center gap-1 text-[9px] font-bold text-slate-400"><input type="checkbox" checked={reason.paid} onChange={(event) => setHrConfigDraft((current) => ({ ...current, leaveReasons: current.leaveReasons.map((item, itemIndex) => itemIndex === index ? { ...item, paid: event.target.checked } : item) }))} /> Tetap dibayar</label></div>)}</div></div>
              <div className="space-y-4"><label className="ui-form-group"><span className="ui-form-label">Toleransi telat sebelum penalti</span><div className="relative"><input type="number" min="0" max="180" value={hrConfigDraft.latePenaltyGraceMinutes} onChange={(event) => setHrConfigDraft((current) => ({ ...current, latePenaltyGraceMinutes: Number(event.target.value) }))} className="ui-input pr-16 font-mono" /><span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">menit</span></div></label><div><p className="ui-form-label mb-2">Hari kerja</p><div className="flex flex-wrap gap-1.5">{['Min','Sen','Sel','Rab','Kam','Jum','Sab'].map((label, day) => { const active = hrConfigDraft.workingDays.includes(day); return <button type="button" key={label} onClick={() => setHrConfigDraft((current) => ({ ...current, workingDays: active ? current.workingDays.filter((value) => value !== day) : [...current.workingDays, day].sort() }))} className={`h-9 min-w-10 rounded-xl border px-2 text-[9px] font-black ${active ? 'border-[var(--primary)] bg-[var(--primary)] text-white' : 'border-slate-200 bg-white text-slate-400'}`}>{label}</button>; })}</div></div></div>
            </div>
          </div>

          {/* ── Aturan Penalty & Lembur ── */}
          <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 md:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h3 className="text-sm font-bold">Aturan Penalty Telat & Lembur</h3><p className="mt-1 text-[10px] font-semibold text-slate-400">Dipakai saat finalisasi payroll untuk semua staff. Nominal bisa diubah kapan saja.</p></div>
              <button type="button" onClick={() => void saveHrPolicy()} disabled={loading} className="ui-button ui-button-primary gap-2"><Save className="h-3.5 w-3.5" /> Simpan aturan</button>
            </div>
            <div className="mt-4 grid gap-5 lg:grid-cols-[1fr_260px]">
              <div>
                <p className="ui-form-label mb-2">Potongan telat bertingkat (per kejadian)</p>
                <div className="space-y-2">
                  {tiersDraft.map((tier, index) => (
                    <div key={index} className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--panel-border)] bg-white p-2.5 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                      <label className="block">
                        <span className="mb-1 block text-[10px] font-black uppercase tracking-wider text-slate-400">
                          {index === tiersDraft.length - 1 ? 'Telat lebih dari (menit)' : 'Telat sampai (menit)'}
                        </span>
                        <input type="number" min={1} inputMode="numeric" value={tier.maxMinutes}
                          onChange={(e) => updateTier(index, { maxMinutes: Number(e.target.value) || 0 })}
                          className="ui-input w-full font-mono text-sm" />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[10px] font-black uppercase tracking-wider text-slate-400">Potongan (Rp)</span>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400">Rp</span>
                          <input type="number" min={0} inputMode="numeric" value={tier.amount}
                            onChange={(e) => updateTier(index, { amount: Number(e.target.value) || 0 })}
                            className="ui-input w-full !pl-9 font-mono text-sm" placeholder="0" />
                        </div>
                      </label>
                      <button type="button" onClick={() => removeTier(index)} title="Hapus tingkat"
                        className="h-10 w-10 shrink-0 rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600"><X className="mx-auto h-4 w-4" /></button>
                    </div>
                  ))}
                  <button type="button" onClick={addTier} className="text-[12px] font-bold text-[var(--primary-hover)] hover:underline">+ Tambah tingkat</button>
                </div>
                <p className="mt-2 text-[10px] leading-snug text-slate-400">Telat melebihi batas tertinggi memakai tarif tingkat terakhir. Bila semua nominal 0, sistem memakai tarif "Potongan/Menit" per staff (lama). Toleransi telat diatur di Kebijakan HR di atas.</p>
              </div>
              <div className="space-y-4">
                <label className="ui-form-group"><span className="ui-form-label">Lembur dihitung mulai</span><div className="relative"><input type="number" min={0} max={480} value={hrConfigDraft.overtimeMinMinutes ?? 30} onChange={(e) => setHrConfigDraft((c) => ({ ...c, overtimeMinMinutes: Number(e.target.value) }))} className="ui-input pr-16 font-mono" /><span className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">menit</span></div></label>
                <p className="text-[10px] leading-snug text-slate-400">Kelebihan kerja setelah jadwal pulang dihitung lembur bila mencapai menit ini. Tarif lembur/jam diatur per staff di tombol "Atur Gaji".</p>
              </div>
            </div>
          </div>

          {/* ── Rekap Payroll Bulanan ── */}
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="ui-stat-label">Rekap Payroll</p>
                <h3 className="ui-section-title">Gaji Flat Bulanan Karyawan</h3>
              </div>
              <div className="flex items-center gap-2">
                <label className="ui-form-label">Periode</label>
                <input type="month" className="ui-input w-auto"
                  value={slipPeriod}
                  onChange={(e) => setSlipPeriod(e.target.value)} />
              </div>
            </div>

            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-3">
              <div className="flex items-center gap-2">
                <span className={`rounded-full px-2.5 py-1 text-[9px] font-black tracking-wider ${payrollPeriodStatus === 'LOCKED' ? 'bg-slate-900 text-white' : payrollPeriodStatus === 'PAID' ? 'bg-emerald-100 text-emerald-700' : payrollPeriodStatus === 'FINALIZED' ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-700'}`}>{payrollPeriodStatus}</span>
                <div>
                  <p className="text-[11px] font-black text-[var(--text-primary)]">Kontrol Periode Payroll & Sinkron Jurnal</p>
                  <p className="text-[9.5px] font-semibold text-[var(--text-tertiary)]">
                    Finalisasi otomatis menghitung telat, lembur, kasbon, dan penalti operasional aktif ({money(periodOtherPenaltiesTotal)}). Setelah difinalisasi, gaji muncul di Rekomendasi Jurnal Keuangan atau bisa langsung diposting dari sini.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(payrollPeriodStatus === 'DRAFT' || payrollPeriodStatus === 'FINALIZED') && <button type="button" disabled={loading} onClick={() => void finalizePeriod()} className="ui-button ui-button-secondary min-h-8 px-3 text-[10px]">{payrollPeriodStatus === 'FINALIZED' ? 'Hitung ulang snapshot' : 'Finalisasi periode'}</button>}
                {payrollPeriodStatus === 'FINALIZED' && <button type="button" disabled={loading} onClick={() => void markPeriodPaid()} className="ui-button ui-button-primary min-h-8 px-3 text-[10px]">Tandai dibayar</button>}
                {payrollPeriodStatus === 'PAID' && <button type="button" disabled={loading} onClick={() => void lockPeriod()} className="ui-button ui-button-primary min-h-8 px-3 text-[10px]">Kunci payroll</button>}
                {isPayrollPostedToJournal ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[10px] font-extrabold text-emerald-700">
                    ✓ Sudah Dijurnal ({slipPeriod})
                  </span>
                ) : periodSnapshots.length > 0 && periodNetTotal > 0 ? (
                  <>
                    <button
                      type="button"
                      disabled={postingJournal}
                      onClick={() => void postPayrollToJournal()}
                      className="inline-flex min-h-8 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-[10px] font-extrabold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                    >
                      <FileCheck2 className="h-3.5 w-3.5" />
                      {postingJournal ? 'Memposting...' : `Posting Gaji ke Jurnal (${money(periodNetTotal)})`}
                    </button>
                    {onNavigateAccounting && (
                      <button
                        type="button"
                        onClick={onNavigateAccounting}
                        className="inline-flex min-h-8 items-center gap-1 rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-[10px] font-extrabold text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                      >
                        Lihat Rekomendasi Jurnal →
                      </button>
                    )}
                  </>
                ) : null}
              </div>
            </div>

            <div className="space-y-2">
              {branchStaff.map((staff) => {
                const profile = data.payrollProfiles.find((p) => p.user_id === staff.id);
                const slip = slipStaff?.id === staff.id ? buildSlip(staff, slipPeriod) : null;
                const grossSalary = profile
                  ? (profile.base_salary + (profile.meal_allowance || 0) + (profile.transport_allowance || 0))
                  : 0;

                return (
                  <div key={staff.id} className="rounded-2xl border"
                    style={{ borderColor: 'var(--panel-border)', background: 'var(--surface-card)' }}>
                    {/* Row header */}
                    <div className="flex flex-wrap items-center gap-3 p-4">
                      {/* Avatar */}
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-bold text-white text-[13px]"
                        style={{ background: 'var(--primary)' }}>
                        {staff.name.slice(0, 2).toUpperCase()}
                      </div>

                      {/* Name + role */}
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-[13px]" style={{ color: 'var(--text-primary)' }}>{staff.name}</p>
                        <p className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                          {staff.role}
                          {staff.joinDate && ` · Bergabung ${new Date(staff.joinDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`}
                          {staff.phone && ` · ${staff.phone}`}
                        </p>
                      </div>

                      {/* Gaji total */}
                      <div className="text-right shrink-0">
                        <p className="text-[14px] font-extrabold tabular-nums" style={{ color: profile ? 'var(--primary-solid)' : 'var(--text-tertiary)' }}>
                          {profile ? `Rp ${grossSalary.toLocaleString('id-ID')}` : 'Belum diatur'}
                        </p>
                        <p className="text-[10px] font-medium" style={{ color: 'var(--text-tertiary)' }}>gaji kotor / bulan</p>
                      </div>

                      {/* Actions */}
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button onClick={() => openPayroll(staff)}
                          className="ui-button ui-button-soft gap-1.5 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                          <WalletCards className="h-3.5 w-3.5" />
                          Atur Gaji
                        </button>
                        <button
                          onClick={() => setSlipStaff(slipStaff?.id === staff.id ? null : staff)}
                          className="ui-button ui-button-secondary gap-1.5 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                          Slip Gaji
                        </button>
                        <button
                          onClick={() => setHistoryStaff(staff)}
                          className="ui-button ui-button-secondary gap-1.5 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                          <History className="h-3.5 w-3.5" />
                          Histori
                        </button>
                        <button onClick={() => openKasbon(staff)}
                          className="ui-button ui-button-secondary gap-1.5 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                          <Plus className="h-3.5 w-3.5" />
                          Kasbon
                        </button>
                      </div>
                    </div>

                    {/* Expanded slip preview */}
                    {slipStaff?.id === staff.id && (
                      <div className="border-t px-4 pb-4 pt-3 space-y-3"
                        style={{ borderColor: 'var(--panel-border-light)', background: 'var(--surface-secondary)' }}>
                        {slip ? (
                          <>
                            <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-tertiary)' }}>
                              Slip Gaji — {slip.periodLabel}
                            </p>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {[
                                { label: 'Gaji Pokok', value: slip.baseSalary, color: 'var(--text-primary)' },
                                { label: 'Tunjangan Makan', value: slip.mealAllowance },
                                { label: 'Tunjangan Transport', value: slip.transportAllowance },
                                { label: `Lembur (${slip.overtimeMinutes} mnt)`, value: slip.overtimePay, color: slip.overtimePay > 0 ? 'var(--accent-green)' : undefined },
                                { label: 'Bonus', value: slip.bonus, color: slip.bonus > 0 ? 'var(--accent-green)' : undefined },
                                { label: 'Gaji Kotor', value: slip.grossSalary, color: 'var(--primary-solid)', bold: true },
                                { label: 'Potongan Terlambat', value: -slip.lateDeduction, color: slip.lateDeduction > 0 ? 'var(--accent-red)' : undefined },
                                { label: 'Kasbon', value: -slip.kasbonDeduction, color: slip.kasbonDeduction > 0 ? 'var(--accent-red)' : undefined },
                              ].map((s) => (
                                <div key={s.label} className="rounded-xl p-2.5"
                                  style={{ background: 'var(--surface-card)', border: '1px solid var(--panel-border)' }}>
                                  <p className="ui-stat-label">{s.label}</p>
                                  <p className={`mt-1 text-[13px] tabular-nums ${s.bold ? 'font-extrabold' : 'font-bold'}`}
                                    style={{ color: s.color || 'var(--text-secondary)' }}>
                                    Rp {Math.abs(s.value).toLocaleString('id-ID')}
                                  </p>
                                </div>
                              ))}
                            </div>

                            {/* Bonus manual (reward) */}
                            <div className="flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2.5"
                              style={{ borderColor: 'var(--panel-border)', background: 'var(--surface-card)' }}>
                              <span className="text-[11px] font-bold" style={{ color: 'var(--text-secondary)' }}>Bonus / Reward {slip.periodLabel}</span>
                              <div className="relative ml-auto">
                                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] font-bold" style={{ color: 'var(--text-tertiary)' }}>Rp</span>
                                <input type="number" min={0} value={bonusDraft}
                                  onChange={(e) => setBonusDraft(e.target.value === '' ? '' : Number(e.target.value))}
                                  className="ui-input w-32 !pl-7 font-mono text-[12px]" placeholder="0" />
                              </div>
                              <button type="button" disabled={savingBonus} onClick={() => void saveBonus(staff)}
                                className="ui-button ui-button-secondary text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                                Simpan Bonus
                              </button>
                            </div>

                            {/* Total bersih */}
                            <div className="flex items-center justify-between rounded-xl border px-4 py-3"
                              style={{ background: 'var(--primary-soft)', borderColor: 'var(--primary-border)' }}>
                              <span className="font-bold text-[13px]" style={{ color: 'var(--primary-text)' }}>
                                Total Gaji Bersih
                              </span>
                              <span className="text-[20px] font-extrabold tabular-nums" style={{ color: 'var(--primary-solid)' }}>
                                Rp {slip.netSalary.toLocaleString('id-ID')}
                              </span>
                            </div>

                            {/* Send WA */}
                            <div className="flex justify-end">
                              <a
                                href={buildWhatsAppSlipUrl(slip, currentBranch.name)}
                                target="_blank" rel="noreferrer"
                                className="ui-button ui-button-primary gap-2"
                                style={{ background: '#25d366', borderColor: '#25d366' }}
                              >
                                <MessageCircle className="h-4 w-4" />
                                Kirim via WhatsApp
                              </a>
                            </div>

                            <p className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                              Hadir: {slip.attendanceCount} hari · Terlambat: {slip.lateMinutes} menit
                            </p>
                          </>
                        ) : (
                          <p className="py-4 text-center text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                            Komponen payroll belum diatur untuk karyawan ini.{' '}
                            <button className="font-bold underline" style={{ color: 'var(--primary-hover)' }}
                              onClick={() => openPayroll(staff)}>
                              Atur sekarang
                            </button>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* ── Kasbon Pending ── */}
          {(data.kasbonRecords || []).filter((k) => k.status === 'PENDING').length > 0 && (
            <div>
              <p className="ui-stat-label mb-2">Kasbon Menunggu Persetujuan</p>
              <div className="space-y-2">
                {(data.kasbonRecords || []).filter((k) => k.status === 'PENDING').map((k) => (
                  <div key={k.id} className="flex flex-wrap items-center gap-3 rounded-2xl border p-3"
                    style={{ borderColor: 'var(--warning-soft)', background: 'var(--warning-soft)' }}>
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-[13px]" style={{ color: 'var(--text-primary)' }}>{k.staffName}{k.branchName ? <span className="ml-1 text-[11px] font-semibold text-slate-500">· {k.branchName}</span> : null}</p>
                      <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {k.reason} · Potongan: {k.deduct_month || '-'} · Diajukan: {new Date(k.requested_at).toLocaleDateString('id-ID')}
                      </p>
                    </div>
                    <p className="font-extrabold tabular-nums text-[14px]" style={{ color: 'var(--accent-amber)' }}>
                      Rp {k.amount.toLocaleString('id-ID')}
                    </p>
                    <div className="flex gap-2 shrink-0">
                      <button onClick={() => void approveKasbon(k, 'APPROVED')}
                        className="ui-button ui-button-primary gap-1 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                        Setujui
                      </button>
                      <button onClick={() => void approveKasbon(k, 'REJECTED')}
                        className="ui-button ui-button-danger gap-1 text-[11px]" style={{ minHeight: '32px', padding: '0 12px' }}>
                        Tolak
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {detailStaff && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-md"
          style={{ background: 'rgba(24,24,27,0.45)' }}>
          <div className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-2xl border bg-white p-5"
            style={{ borderColor: 'var(--panel-border)' }}>
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserRoundSearch className="h-5 w-5" style={{ color: 'var(--primary-hover)' }} />
                <div>
                  <h3 className="font-bold" style={{ color: 'var(--text-primary)' }}>{detailStaff.name}</h3>
                  <p className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>{detailDateKey ? `${new Date(`${detailDateKey}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}` : 'Riwayat 30 hari'} — {detailStaff.role}</p>{detailDateKey && <button type="button" onClick={() => setDetailDateKey(null)} className="mt-0.5 text-[11px] font-bold text-[var(--primary-hover)] underline">Lihat semua riwayat</button>}
                </div>
              </div>
              <button onClick={() => { setDetailStaff(null); setDetailDateKey(null); }} className="ui-icon-button h-8 w-8" aria-label="Tutup"><X className="h-4 w-4" /></button>
            </div>
            {detailRecords.length === 0 ? (
              <p className="py-10 text-center text-[12px] font-medium" style={{ color: 'var(--text-tertiary)' }}>Belum ada catatan.</p>
            ) : (
              detailRecords.map((record) => (
                <div key={record.id} className="mb-2 flex items-center justify-between gap-3 rounded-xl border p-3"
                  style={{ borderColor: 'var(--panel-border)', background: 'var(--surface-card)' }}>
                  <div className="flex min-w-0 items-center gap-3">
                    {record.photoUrl ? (
                      <a href={record.photoUrl} target="_blank" rel="noopener noreferrer" title="Buka selfie ukuran penuh"
                        className="block h-16 w-16 shrink-0 overflow-hidden rounded-xl border" style={{ borderColor: 'var(--panel-border)' }}>
                        <img src={optimizeCloudinaryImage(record.photoUrl, 160)} alt={`Selfie ${detailStaff.name}`} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                      </a>
                    ) : (
                      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border text-center text-[9px] font-bold leading-tight"
                        style={{ borderColor: 'var(--panel-border)', color: 'var(--text-tertiary)' }}>Tanpa selfie</div>
                    )}
                    <div className="min-w-0">
                      <p className="text-[12px] font-bold" style={{ color: 'var(--text-primary)' }}>{record.type === 'CLOCK_IN' ? 'Clock in' : 'Clock out'}</p>
                      <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>{new Date(record.timestamp).toLocaleString('id-ID', { timeZone: record.timeZone || undefined })}</p>
                      <p className="truncate text-[11px]" style={{ color: 'var(--text-tertiary)' }}>{record.branchName || record.location}{typeof record.distanceMeters === 'number' ? ` · ${Math.round(record.distanceMeters)} m dari titik` : ''}</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold"
                    style={{ color: record.status === 'LATE' ? 'var(--accent-red)' : 'var(--accent-green)' }}>
                    {record.status === 'LATE' ? `TERLAMBAT ${record.minutesLate || 0} MENIT` : 'TEPAT WAKTU'}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {payrollStaff && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-md"
          style={{ background: 'rgba(24,24,27,0.45)' }}>
          <div className="w-full max-w-lg rounded-2xl border bg-white"
            style={{ borderColor: 'var(--panel-border)', boxShadow: '0 24px 60px rgba(0,0,0,0.15)' }}>
            {/* Header */}
            <div className="flex items-center justify-between border-b px-5 py-4"
              style={{ borderColor: 'var(--panel-border-light)' }}>
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl"
                  style={{ background: 'var(--primary-soft)', color: 'var(--primary-hover)' }}>
                  <WalletCards className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-[14px] font-bold" style={{ color: 'var(--text-primary)' }}>Komponen Payroll</h3>
                  <p className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>{payrollStaff.name} — Gaji flat bulanan</p>
                </div>
              </div>
              <button onClick={() => setPayrollStaff(null)} className="ui-icon-button h-8 w-8"><X className="h-4 w-4" /></button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-3">
              <p className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                Semua nominal bersifat <strong>flat per bulan</strong> — tidak berubah berdasarkan jumlah hari kalender.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                {([
                  { key: 'baseSalary',            label: 'Gaji Pokok (Flat / Bulan)' },
                  { key: 'mealAllowance',          label: 'Tunjangan Makan' },
                  { key: 'transportAllowance',     label: 'Tunjangan Transport' },
                  { key: 'overtimeHourlyRate',     label: 'Lembur / Jam' },
                  { key: 'lateDeductionPerMinute', label: 'Potongan Terlambat / Menit' },
                ] as const).map(({ key, label }) => (
                  <label key={key} className="ui-form-group">
                    <span className="ui-form-label">{label}</span>
                    <div className="relative">
                      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[11px] font-bold" style={{ color: 'var(--text-tertiary)' }}>Rp</span>
                      <input type="number" min="0" className="ui-input !pl-9 font-mono"
                        value={payroll[key]}
                        onChange={(e) => setPayroll({ ...payroll, [key]: Number(e.target.value) })} />
                    </div>
                  </label>
                ))}
              </div>
              {/* Preview total */}
              <div className="flex items-center justify-between rounded-xl border px-4 py-3 mt-2"
                style={{ background: 'var(--primary-soft)', borderColor: 'var(--primary-border)' }}>
                <span className="text-[12px] font-bold" style={{ color: 'var(--primary-text)' }}>Gaji Kotor / Bulan</span>
                <span className="text-[18px] font-extrabold tabular-nums" style={{ color: 'var(--primary-solid)' }}>
                  Rp {(payroll.baseSalary + payroll.mealAllowance + payroll.transportAllowance).toLocaleString('id-ID')}
                </span>
              </div>
            </div>

            {/* Footer */}
            <div className="flex justify-end gap-2 border-t px-5 py-4"
              style={{ borderColor: 'var(--panel-border-light)' }}>
              <button onClick={() => setPayrollStaff(null)} className="ui-button ui-button-secondary">Batal</button>
              <button onClick={() => void savePayroll()} disabled={loading} className="ui-button ui-button-primary">
                Simpan Komponen Payroll
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Kasbon ── */}
      {kasbonStaff && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-md"
          style={{ background: 'rgba(24,24,27,0.45)' }}>
          <div className="w-full max-w-md rounded-2xl border bg-white"
            style={{ borderColor: 'var(--panel-border)', boxShadow: '0 24px 60px rgba(0,0,0,0.15)' }}>
            <div className="flex items-center justify-between border-b px-5 py-4"
              style={{ borderColor: 'var(--panel-border-light)' }}>
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl"
                  style={{ background: 'var(--warning-soft)', color: 'var(--accent-amber)' }}>
                  <Minus className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-[14px] font-bold" style={{ color: 'var(--text-primary)' }}>Catat Kasbon</h3>
                  <p className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>{kasbonStaff.name}</p>
                </div>
              </div>
              <button onClick={() => setKasbonStaff(null)} className="ui-icon-button h-8 w-8"><X className="h-4 w-4" /></button>
            </div>

            <div className="p-5 space-y-3">
              <div className="ui-form-group">
                <label className="ui-form-label">Nominal Kasbon (Rp)</label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[11px] font-bold" style={{ color: 'var(--text-tertiary)' }}>Rp</span>
                  <input type="number" min="1" className="ui-input !pl-9 font-mono"
                    placeholder="0" value={kasbonAmount}
                    onChange={(e) => setKasbonAmount(e.target.value === '' ? '' : Number(e.target.value))} />
                </div>
                {(() => {
                  const profile = data.payrollProfiles.find((p) => p.user_id === kasbonStaff.id);
                  if (!profile?.base_salary) return null;
                  const maxKasbon = Math.round(profile.base_salary * 0.5);
                  return (
                    <p className="text-[11px] font-medium mt-1" style={{ color: 'var(--text-tertiary)' }}>
                      Maks. kasbon: Rp {maxKasbon.toLocaleString('id-ID')} (50% gaji pokok)
                    </p>
                  );
                })()}
              </div>

              <div className="ui-form-group">
                <label className="ui-form-label">Keterangan / Alasan</label>
                <input type="text" className="ui-input" placeholder="Keperluan mendesak..."
                  value={kasbonReason}
                  onChange={(e) => setKasbonReason(e.target.value)} />
              </div>

              <div className="ui-form-group">
                <label className="ui-form-label">Bulan Pemotongan Gaji</label>
                <input type="month" className="ui-input"
                  value={kasbonMonth}
                  onChange={(e) => setKasbonMonth(e.target.value)} />
                <p className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  Kasbon akan otomatis dipotong dari slip gaji bulan yang dipilih.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t px-5 py-4"
              style={{ borderColor: 'var(--panel-border-light)' }}>
              <button onClick={() => setKasbonStaff(null)} className="ui-button ui-button-secondary">Batal</button>
              <button onClick={() => void submitKasbon()} disabled={loading} className="ui-button ui-button-primary gap-1.5">
                <Send className="h-3.5 w-3.5" />
                Ajukan Kasbon
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Histori Gaji per Staff ── */}
      {historyStaff && (() => {
        const snaps = (data.payrollSnapshots || [])
          .filter((s) => s.user_id === historyStaff.id)
          .sort((a, b) => b.period.localeCompare(a.period));
        const totalNet = snaps.reduce((sum, s) => sum + Number(s.net_salary || 0), 0);
        const statusOf = (period: string) => (data.payrollPeriods || []).find((p) => p.period === period)?.status || 'FINALIZED';
        return (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 backdrop-blur-md" style={{ background: 'rgba(24,24,27,0.45)' }}>
            <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border bg-white p-5" style={{ borderColor: 'var(--panel-border)' }}>
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <History className="h-5 w-5" style={{ color: 'var(--primary-hover)' }} />
                  <div>
                    <h3 className="font-bold" style={{ color: 'var(--text-primary)' }}>Histori Gaji — {historyStaff.name}</h3>
                    <p className="text-[11px] font-medium" style={{ color: 'var(--text-tertiary)' }}>{snaps.length} periode terfinalisasi · Total {money(totalNet)}</p>
                  </div>
                </div>
                <button onClick={() => setHistoryStaff(null)} className="ui-icon-button h-8 w-8"><X className="h-4 w-4" /></button>
              </div>
              {snaps.length === 0 ? (
                <p className="py-10 text-center text-[12px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                  Belum ada histori. Histori gaji muncul setelah periode payroll <b>difinalisasi</b> pada rekap payroll.
                </p>
              ) : (
                <div className="space-y-2">
                  {snaps.map((s) => {
                    const slip = buildSlip(historyStaff, s.period);
                    const status = statusOf(s.period);
                    const [yr, mo] = s.period.split('-').map(Number);
                    const label = new Date(yr, mo - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
                    return (
                      <div key={s.id} className="rounded-2xl border p-4" style={{ borderColor: 'var(--panel-border)', background: 'var(--surface-card)' }}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-[13px] font-bold" style={{ color: 'var(--text-primary)' }}>{label}</p>
                            <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              Kotor {money(Number(s.gross_salary || 0))} · Potongan {money(Number(s.total_deduction || 0))} · Hadir {s.attendance_count} hari · Telat {s.late_minutes} mnt
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`rounded-full px-2.5 py-1 text-[9px] font-black tracking-wider ${status === 'LOCKED' ? 'bg-slate-900 text-white' : status === 'PAID' ? 'bg-emerald-100 text-emerald-700' : 'bg-sky-100 text-sky-700'}`}>{status}</span>
                            <span className="text-[15px] font-extrabold tabular-nums" style={{ color: 'var(--primary-solid)' }}>{money(Number(s.net_salary || 0))}</span>
                          </div>
                        </div>
                        {slip && (
                          <div className="mt-3 flex justify-end">
                            <a href={buildWhatsAppSlipUrl(slip, currentBranch.name)} target="_blank" rel="noreferrer"
                              className="ui-button gap-2 text-[11px]" style={{ minHeight: '32px', padding: '0 12px', background: '#25d366', borderColor: '#25d366', color: '#fff' }}>
                              <MessageCircle className="h-3.5 w-3.5" /> Kirim ulang via WA
                            </a>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </section>
  );
});
