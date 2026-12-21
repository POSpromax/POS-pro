import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Award, Ban, CheckCircle2, ClipboardCheck, RefreshCw, RotateCcw, Save, ShieldAlert, UserX,
} from 'lucide-react';
import type { AttendanceRecord, Branch, UserAccount } from '../../types/pos';
import type { DisciplineWarning, LeaveRequest } from '../../services/hrService';
import {
  acknowledgeDisciplineWarning, issueDisciplineWarning, updateDisciplineWarning,
} from '../../services/hrService';
import { listCloudAttendance } from '../../services/attendanceService';
import type { ShiftAssignment } from '../../services/scheduleService';
import {
  DEFAULT_DISCIPLINE_RULES, DISCIPLINE_RULE_LABEL, describeDisciplineTrigger, evaluateStaffDiscipline,
  normalizeDisciplineRules, type DisciplineEvaluation, type DisciplineLevelAction, type DisciplineRules,
} from '../../utils/hrDiscipline';

interface DisciplinePanelProps {
  activeUser: UserAccount;
  staffAccounts: UserAccount[];
  attendanceRecords: AttendanceRecord[];
  leaveRequests: LeaveRequest[];
  warnings: DisciplineWarning[];
  disciplineReady: boolean;
  rules: DisciplineRules;
  workingDays: number[];
  canManage: boolean;
  currentBranch: Branch;
  /** Jadwal per tanggal bulan terpilih (bila sudah dimuat) → menentukan hari kerja vs OFF. */
  scheduleAssignments?: ShiftAssignment[];
  /** true setelah jadwal bulan terpilih selesai dimuat (auto-terbit menunggu ini). */
  scheduleReady?: boolean;
  onSaveRules: (rules: DisciplineRules) => Promise<void>;
  onRefresh: () => Promise<void> | void;
  onShowToast: (title: string, message: string) => void;
}

const jakartaTodayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

const statusBadge = (status: DisciplineWarning['status']) => {
  if (status === 'ACKNOWLEDGED') return 'bg-sky-50 text-sky-700 ring-sky-200';
  if (status === 'RESOLVED') return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  if (status === 'REVOKED') return 'bg-slate-100 text-slate-600 ring-slate-200';
  return 'bg-amber-50 text-amber-800 ring-amber-200';
};
const statusLabel = (status: DisciplineWarning['status']) => {
  if (status === 'ACKNOWLEDGED') return 'Dikonfirmasi';
  if (status === 'RESOLVED') return 'Selesai';
  if (status === 'REVOKED') return 'Dibatalkan';
  return 'Aktif';
};
const kpiTone = (tone: string) => {
  if (tone === 'good') return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  if (tone === 'bad') return 'bg-rose-50 text-rose-700 ring-rose-200';
  if (tone === 'warn') return 'bg-amber-50 text-amber-800 ring-amber-200';
  return 'bg-slate-50 text-slate-600 ring-slate-200';
};

const Toggle = ({ checked, onChange, label, hint }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint?: string }) => (
  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--panel-border)] bg-white p-2.5">
    <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-600" />
    <span className="min-w-0">
      <span className="block text-[11px] font-bold text-[var(--text-primary)]">{label}</span>
      {hint && <span className="mt-0.5 block text-[9.5px] font-semibold leading-snug text-[var(--text-tertiary)]">{hint}</span>}
    </span>
  </label>
);

export const DisciplinePanel: React.FC<DisciplinePanelProps> = ({
  activeUser, staffAccounts, attendanceRecords, leaveRequests, warnings, disciplineReady, rules,
  workingDays, canManage, currentBranch, scheduleAssignments = [], scheduleReady = true, onSaveRules, onRefresh, onShowToast,
}) => {
  const liveRules = useMemo(() => normalizeDisciplineRules(rules), [rules]);
  const [draft, setDraft] = useState<DisciplineRules>(() => normalizeDisciplineRules(rules));
  const [month, setMonth] = useState(() => jakartaTodayKey().slice(0, 7));
  const [monthRecords, setMonthRecords] = useState<AttendanceRecord[] | null>(null);
  const [loadedMonth, setLoadedMonth] = useState('');
  const [loadingMonth, setLoadingMonth] = useState(true);
  const [monthLoadFailed, setMonthLoadFailed] = useState(false);
  const [monthVersion, setMonthVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [showAllWarnings, setShowAllWarnings] = useState(() => !canManage);
  const autoRunKeyRef = useRef('');

  useEffect(() => { setDraft(normalizeDisciplineRules(rules)); }, [rules]);

  const eligibleStaff = useMemo(
    () => staffAccounts.filter((staff) => staff.isActive !== false && !['OWNER', 'SUPER_OWNER'].includes(staff.role)),
    [staffAccounts],
  );

  const todayKey = jakartaTodayKey();
  const currentMonth = todayKey.slice(0, 7);

  // Ambil data absensi LENGKAP untuk bulan yang dipilih. Data yang dimuat App
  // hanya 30 hari terakhir; tanpa ini evaluasi bulan lama tidak akurat (alpha
  // tidak terhitung) dan awal bulan bisa terpotong.
  useEffect(() => {
    let cancelled = false;
    const [year, monthNumber] = month.split('-').map(Number);
    if (!year || !monthNumber) return undefined;
    const fromIso = new Date(Date.UTC(year, monthNumber - 1, 1) - 7 * 3600_000).toISOString();
    const toIso = new Date(Date.UTC(year, monthNumber, 1) - 7 * 3600_000).toISOString();
    setLoadingMonth(true);
    setMonthLoadFailed(false);
    setLoadedMonth('');
    setMonthRecords(null);
    void listCloudAttendance(currentBranch.id, undefined, 'ALL', { from: fromIso, to: toIso })
      .then((rows) => {
        if (cancelled) return;
        setMonthRecords(rows);
        setLoadedMonth(month);
        setLoadingMonth(false);
      })
      .catch(() => {
        if (cancelled) return;
        setMonthRecords(null);
        setMonthLoadFailed(true);
        setLoadedMonth(month);
        setLoadingMonth(false);
      });
    return () => { cancelled = true; };
  }, [month, monthVersion, currentBranch.id, activeUser.id]);

  const evaluationRecords = monthRecords ?? attendanceRecords;
  const trackingStart = useMemo(() => {
    let min = '';
    for (const record of [...(monthRecords || []), ...attendanceRecords]) {
      const dateKey = new Date(record.timestamp).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
      if (!min || dateKey < min) min = dateKey;
    }
    return min || `${month}-01`;
  }, [monthRecords, attendanceRecords, todayKey, month]);

  const recordsByStaff = useMemo(() => {
    const map = new Map<string, AttendanceRecord[]>();
    for (const record of evaluationRecords) {
      const list = map.get(record.staffId);
      if (list) list.push(record);
      else map.set(record.staffId, [record]);
    }
    return map;
  }, [evaluationRecords]);

  const evaluationStaff = useMemo(
    () => (canManage ? eligibleStaff : eligibleStaff.filter((staff) => staff.id === activeUser.id)),
    [canManage, eligibleStaff, activeUser.id],
  );

  const evaluations = useMemo<DisciplineEvaluation[]>(() => {
    return evaluationStaff.map((staff) => evaluateStaffDiscipline({
      staffId: staff.id,
      staffName: staff.name,
      month,
      todayKey,
      records: recordsByStaff.get(staff.id) || [],
      leaves: leaveRequests,
      workingDays,
      staffWorkDays: staff.workDays,
      joinDate: staff.joinDate || null,
      trackingStart,
      rules: liveRules,
      assignments: scheduleAssignments,
    }));
  }, [canManage, evaluationStaff, month, todayKey, recordsByStaff, leaveRequests, workingDays, trackingStart, liveRules, scheduleAssignments]);

  const evaluationByStaff = useMemo(
    () => new Map(evaluations.map((item) => [item.staffId, item])),
    [evaluations],
  );
  const myEvaluation = evaluationByStaff.get(activeUser.id);

  const warningKey = (staffId: string, period: string, level: number) => `${staffId}:${period}:${level}`;
  const warningKeys = useMemo(
    () => new Set(warnings.map((warning) => warningKey(warning.user_id, warning.period, warning.level))),
    [warnings],
  );

  const pendingEvaluations = useMemo(
    () => (canManage ? evaluations.filter((item) => item.suggestedLevel > 0
      && !warningKeys.has(warningKey(item.staffId, month, item.suggestedLevel))
      && !['RESOLVED', 'REVOKED'].includes(
        warnings.find((warning) => warning.user_id === item.staffId && warning.period === month && warning.level === item.suggestedLevel)?.status || '',
      )) : []),
    [canManage, evaluations, month, warningKeys, warnings],
  );

  const activeWarningsForMe = warnings.filter((warning) => warning.user_id === activeUser.id && warning.status === 'ACTIVE');
  const visibleWarnings = useMemo(
    () => warnings
      .filter((warning) => (canManage ? true : warning.user_id === activeUser.id))
      .filter((warning) => (showAllWarnings ? true : warning.period === month))
      .slice()
      .sort((left, right) => String(right.issued_at).localeCompare(String(left.issued_at))),
    [warnings, canManage, activeUser.id, showAllWarnings, month],
  );

  const issueOne = async (evaluation: DisciplineEvaluation, silent = false) => {
    const key = warningKey(evaluation.staffId, month, evaluation.suggestedLevel);
    setBusyKey(key);
    try {
      await issueDisciplineWarning({
        branchId: currentBranch.id,
        userId: evaluation.staffId,
        period: month,
        level: evaluation.suggestedLevel,
        code: evaluation.suggestedCode,
        title: evaluation.suggestedTitle,
        message: evaluation.suggestedMessage,
        consequence: evaluation.suggestedConsequence,
        metrics: { ...evaluation.metrics, trigger: evaluation.triggerReasons, kpi: evaluation.kpi.label, score: evaluation.kpi.score },
        recommendedAction: evaluation.suggestedAction,
        notifyEmployee: liveRules.notifyEmployee,
      });
      await Promise.resolve(onRefresh());
      if (!silent) onShowToast('Peringatan Diterbitkan', `${evaluation.suggestedCode} untuk ${evaluation.staffName} telah diterbitkan.`);
    } catch (err) {
      onShowToast('Gagal Menerbitkan Peringatan', err instanceof Error ? err.message : 'Coba lagi.');
    } finally {
      setBusyKey(null);
    }
  };

  const issueAllPending = async (silent = false) => {
    if (!pendingEvaluations.length || loadingMonth || monthLoadFailed || loadedMonth !== month) return;
    setBusyKey('ALL');
    let issued = 0;
    try {
      for (const evaluation of pendingEvaluations) {
        await issueDisciplineWarning({
          branchId: currentBranch.id,
          userId: evaluation.staffId,
          period: month,
          level: evaluation.suggestedLevel,
          code: evaluation.suggestedCode,
          title: evaluation.suggestedTitle,
          message: evaluation.suggestedMessage,
          consequence: evaluation.suggestedConsequence,
          metrics: { ...evaluation.metrics, trigger: evaluation.triggerReasons, kpi: evaluation.kpi.label, score: evaluation.kpi.score },
          recommendedAction: evaluation.suggestedAction,
          notifyEmployee: liveRules.notifyEmployee,
        });
        issued += 1;
      }
      await Promise.resolve(onRefresh());
      if (!silent) onShowToast('Peringatan Diterbitkan', `${issued} peringatan disiplin diterbitkan untuk ${month}.`);
    } catch (err) {
      onShowToast('Sebagian Gagal Diterbitkan', err instanceof Error ? err.message : 'Coba lagi.');
      await Promise.resolve(onRefresh());
    } finally {
      setBusyKey(null);
    }
  };

  // Evaluasi otomatis: hanya sekali per kombinasi bulan+daftar pending, memakai
  // aturan yang SUDAH tersimpan (bukan draft yang belum disimpan).
  useEffect(() => {
    // Auto-terbit hanya untuk bulan berjalan & setelah data absensi bulan itu
    // selesai dimuat. Bulan lama/ belum lengkap harus diterbitkan manual agar
    // tidak salah menuduh karyawan karena data terpotong.
    if (!canManage || !disciplineReady || !liveRules.enabled || !liveRules.autoWarn) return;
    if (loadingMonth || monthLoadFailed || loadedMonth !== month || month !== currentMonth || !scheduleReady) return;
    if (pendingEvaluations.length === 0) return;
    const key = `${month}:${pendingEvaluations.map((item) => warningKey(item.staffId, month, item.suggestedLevel)).join('|')}`;
    if (autoRunKeyRef.current === key) return;
    autoRunKeyRef.current = key;
    void issueAllPending(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage, disciplineReady, liveRules.enabled, liveRules.autoWarn, month, currentMonth, loadingMonth, monthLoadFailed, loadedMonth, scheduleReady, pendingEvaluations.length]);

  const saveRules = async () => {
    setSaving(true);
    try {
      await onSaveRules(normalizeDisciplineRules(draft));
      onShowToast('Aturan Disiplin Disimpan', 'Aturan baru dipakai untuk evaluasi berikutnya.');
    } catch (err) {
      onShowToast('Aturan Gagal Disimpan', err instanceof Error ? err.message : 'Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const patchRule = (key: keyof DisciplineRules['rules'], patch: Partial<DisciplineRules['rules'][typeof key]>) => {
    setDraft((current) => ({ ...current, rules: { ...current.rules, [key]: { ...current.rules[key], ...patch } } }));
  };
  const patchThreshold = (key: keyof DisciplineRules['rules'], index: number, value: number) => {
    const next = [...draft.rules[key].thresholds] as [number, number, number];
    next[index] = Math.max(0, Math.min(999, Math.round(Number(value) || 0)));
    patchRule(key, { thresholds: next });
  };
  const patchLevel = (index: number, patch: Partial<DisciplineRules['levels'][number]>) => {
    setDraft((current) => ({
      ...current,
      levels: current.levels.map((level, levelIndex) => (levelIndex === index ? { ...level, ...patch } : level)) as DisciplineRules['levels'],
    }));
  };

  const acknowledge = async (warning: DisciplineWarning) => {
    setBusyKey(warning.id);
    try {
      await acknowledgeDisciplineWarning({ branchId: currentBranch.id, warningId: warning.id });
      await Promise.resolve(onRefresh());
      onShowToast('Konfirmasi Tersimpan', 'Anda telah mengonfirmasi peringatan ini.');
    } catch (err) {
      onShowToast('Konfirmasi Gagal', err instanceof Error ? err.message : 'Coba lagi.');
    } finally { setBusyKey(null); }
  };

  const updateWarning = async (warning: DisciplineWarning, action: 'RESOLVE' | 'REVOKE_ACCESS' | 'TERMINATE') => {
    if (action !== 'RESOLVE') {
      const label = action === 'REVOKE_ACCESS' ? 'Cabut akses karyawan dari semua cabang' : 'Putus kerja (nonaktifkan akses & profil karyawan)';
      if (!window.confirm(`${label} untuk ${warning.staffName || warning.user_id}?\n\nTindakan ini mengubah status keanggotaan karyawan dan tidak dapat dibatalkan dari layar ini.`)) return;
    }
    setBusyKey(warning.id);
    try {
      await updateDisciplineWarning({
        branchId: currentBranch.id,
        warningId: warning.id,
        ...(action === 'RESOLVE' ? { warningStatus: 'RESOLVED' as const } : { applyAction: action }),
      });
      await Promise.resolve(onRefresh());
      onShowToast(
        action === 'RESOLVE' ? 'Peringatan Diselesaikan' : action === 'REVOKE_ACCESS' ? 'Akses Dicabut' : 'Kerja Sama Diputus',
        action === 'RESOLVE' ? 'Status peringatan menjadi Selesai.' : 'Tindakan tercatat pada peringatan dan keanggotaan karyawan.',
      );
    } catch (err) {
      onShowToast('Tindakan Gagal', err instanceof Error ? err.message : 'Coba lagi.');
    } finally { setBusyKey(null); }
  };

  return (
    <div className="space-y-5">
      {!disciplineReady && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-[11px] font-bold text-amber-900">
          Tabel peringatan disiplin belum ada di database. Terapkan migration <code>202612210078_hr_discipline_warnings.sql</code> agar evaluasi otomatis & riwayat peringatan aktif.
        </div>
      )}

      {activeWarningsForMe.length > 0 && (
        <div className="space-y-2 rounded-2xl border-2 border-rose-200 bg-rose-50/80 p-4">
          <div className="flex items-center gap-2 text-rose-800">
            <ShieldAlert className="h-5 w-5" />
            <p className="text-sm font-black">Peringatan Disiplin untuk Anda ({activeWarningsForMe.length})</p>
          </div>
          {activeWarningsForMe.map((warning) => (
            <div key={warning.id} className="rounded-xl border border-rose-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] font-extrabold text-rose-800">{warning.code} · {warning.title}</p>
                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[9px] font-black text-rose-700">{warning.period}</span>
              </div>
              <p className="mt-1.5 text-[11.5px] font-semibold leading-relaxed text-slate-700">{warning.message}</p>
              {warning.consequence && <p className="mt-1 text-[10.5px] font-bold text-rose-700">Konsekuensi: {warning.consequence}</p>}
              {warning.user_id === activeUser.id && warning.status === 'ACTIVE' && (
                <button
                  type="button"
                  disabled={busyKey === warning.id}
                  onClick={() => void acknowledge(warning)}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-1.5 text-[10.5px] font-black text-white hover:bg-rose-800 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Saya mengerti & konfirmasi
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {!canManage && myEvaluation && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4">
          <div>
            <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">KPI Kehadiran Anda · {month}</p>
            <p className="mt-1 text-lg font-extrabold text-[var(--text-primary)]">
              {myEvaluation.kpi.label}
              <span className="ml-2 text-[11px] font-bold text-[var(--text-tertiary)]">· skor {myEvaluation.kpi.score}/100</span>
            </p>
            <p className="mt-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
              Hadir {myEvaluation.metrics.presentDays} hari · Telat {myEvaluation.metrics.lateCount}× ({myEvaluation.metrics.lateMinutes} mnt) · Alpha {myEvaluation.metrics.absentCount} · Lupa clock-out {myEvaluation.metrics.missingClockOut}
            </p>
          </div>
          <span className={`rounded-full px-3 py-1 text-[10px] font-black ring-1 ring-inset ${kpiTone(myEvaluation.kpi.tone)}`}>
            {myEvaluation.suggestedLevel > 0 ? `Rekomendasi ${myEvaluation.suggestedCode}` : 'Sesuai aturan'}
          </span>
        </div>
      )}

      {canManage && (
        <div className="grid gap-5 xl:grid-cols-[1.05fr_1.25fr]">
          <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 md:p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-[var(--text-primary)]">Aturan Disiplin & Peringatan Otomatis</h3>
                <p className="mt-0.5 text-[10.5px] font-semibold text-[var(--text-tertiary)]">
                  Evaluasi dihitung sistem dari data absensi nyata (telat, alpha, lupa clock-out). Ambang SP1 → SP2 → SP3 berlaku per bulan.
                </p>
              </div>
              <button type="button" onClick={() => setDraft(normalizeDisciplineRules(DEFAULT_DISCIPLINE_RULES))} className="inline-flex items-center gap-1 text-[10px] font-black text-[var(--text-tertiary)] hover:text-[var(--text-primary)]">
                <RotateCcw className="h-3 w-3" /> Reset default
              </button>
            </div>

            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <Toggle checked={draft.enabled} onChange={(value) => setDraft((current) => ({ ...current, enabled: value }))} label="Aktifkan evaluasi disiplin" hint="Matriks & peringatan dihitung dari data absensi." />
              <Toggle checked={draft.autoWarn} onChange={(value) => setDraft((current) => ({ ...current, autoWarn: value }))} label="Terbitkan peringatan otomatis" hint="Saat evaluasi dibuka, peringatan yang memenuhi ambang langsung dibuat." />
              <Toggle checked={draft.notifyEmployee} onChange={(value) => setDraft((current) => ({ ...current, notifyEmployee: value }))} label="Kirim notifikasi ke karyawan" hint="Masuk kotak masuk HR & lonceng notifikasi." />
              <Toggle checked={draft.requireAcknowledge} onChange={(value) => setDraft((current) => ({ ...current, requireAcknowledge: value }))} label="Wajib konfirmasi karyawan" hint="Karyawan menekan 'Saya mengerti' pada peringatan aktif." />
            </div>

            <div className="mt-4 space-y-2">
              <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Ambang pelanggaran per level</p>
              {(Object.keys(DISCIPLINE_RULE_LABEL) as Array<keyof DisciplineRules['rules']>).map((key) => (
                <div key={key} className="grid grid-cols-[1fr_auto] items-center gap-2 rounded-xl border border-[var(--panel-border)] bg-white p-2.5">
                  <label className="flex items-center gap-2 text-[11px] font-bold text-[var(--text-primary)]">
                    <input type="checkbox" checked={draft.rules[key].enabled} onChange={(event) => patchRule(key, { enabled: event.target.checked })} className="h-4 w-4 accent-emerald-600" />
                    {DISCIPLINE_RULE_LABEL[key]}
                  </label>
                  <div className="flex items-center gap-1">
                    {draft.rules[key].thresholds.map((threshold, index) => (
                      <label key={index} className="flex items-center gap-1 text-[9px] font-black text-[var(--text-tertiary)]">
                        SP{index + 1}
                        <input
                          type="number" min={0} max={999} value={threshold}
                          disabled={!draft.rules[key].enabled}
                          onChange={(event) => patchThreshold(key, index, Number(event.target.value))}
                          className="h-8 w-14 rounded-lg border border-[var(--panel-border)] bg-white px-1.5 text-center text-[11px] font-bold tabular-nums disabled:opacity-50"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-2">
              <p className="text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Isi & konsekuensi peringatan</p>
              {draft.levels.map((level, index) => (
                <div key={level.level} className="rounded-xl border border-[var(--panel-border)] bg-white p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[9px] font-black ring-1 ring-inset ${index === 0 ? 'bg-amber-50 text-amber-800 ring-amber-200' : index === 1 ? 'bg-orange-50 text-orange-800 ring-orange-200' : 'bg-rose-50 text-rose-800 ring-rose-200'}`}>{level.code}</span>
                    <input value={level.label} maxLength={40} onChange={(event) => patchLevel(index, { label: event.target.value })} className="ui-input h-8 w-36 text-[11px] font-bold" placeholder="Label" />
                    <input value={level.code} maxLength={12} onChange={(event) => patchLevel(index, { code: event.target.value.toUpperCase() })} className="ui-input h-8 w-20 text-[11px] font-bold" placeholder="Kode" />
                    <select value={level.action} onChange={(event) => patchLevel(index, { action: event.target.value as DisciplineLevelAction })} className="ui-input h-8 w-auto text-[10px] font-bold">
                      <option value="NONE">Tindakan: pembinaan</option>
                      <option value="REVOKE_ACCESS">Saran: cabut akses</option>
                      <option value="TERMINATE">Saran: putus kerja</option>
                    </select>
                  </div>
                  <input value={level.title} maxLength={100} onChange={(event) => patchLevel(index, { title: event.target.value })} className="ui-input mt-2 h-8 w-full text-[11px] font-bold" placeholder="Judul peringatan" />
                  <textarea value={level.message} maxLength={600} rows={2} onChange={(event) => patchLevel(index, { message: event.target.value })} className="ui-input mt-1.5 min-h-14 w-full text-[11px]" placeholder="Pesan; gunakan {violations}, {periodLabel}, {lateCount}, {absentCount}, {missingClockOut}" />
                  <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
                    <input value={level.consequence} maxLength={300} onChange={(event) => patchLevel(index, { consequence: event.target.value })} className="ui-input h-8 w-full text-[10.5px]" placeholder="Konsekuensi bila berulang" />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[9.5px] font-semibold leading-snug text-[var(--text-tertiary)]">
                Placeholder pesan: <code>{'{violations}'}</code>, <code>{'{periodLabel}'}</code>, <code>{'{lateCount}'}</code>, <code>{'{absentCount}'}</code>, <code>{'{missingClockOut}'}</code>, <code>{'{lateMinutes}'}</code>.
              </p>
              <button type="button" disabled={saving} onClick={() => void saveRules()} className="ui-button ui-button-primary min-h-9 px-4 text-[11px]">
                {saving ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Simpan aturan
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-[var(--text-primary)]">Evaluasi KPI & Disiplin Karyawan</h3>
                <p className="mt-0.5 text-[10.5px] font-semibold text-[var(--text-tertiary)]">Semua keputusan dihitung sistem — tidak ada input manual yang bisa meloloskan.</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input type="month" value={month} onChange={(event) => setMonth(event.target.value)} className="ui-input h-9 w-auto text-[11px] font-bold" />
                <button type="button" onClick={() => { setMonthVersion((value) => value + 1); void Promise.resolve(onRefresh()); }} className="inline-flex h-9 items-center gap-1 rounded-lg border border-[var(--panel-border)] bg-white px-2.5 text-[10px] font-black text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                  <RefreshCw className="h-3.5 w-3.5" /> Segarkan
                </button>
                {pendingEvaluations.length > 0 && (
                  <button
                    type="button" disabled={busyKey === 'ALL' || !disciplineReady || loadingMonth || loadedMonth !== month}
                    onClick={() => void issueAllPending(false)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-700 px-3 text-[10px] font-black text-white hover:bg-rose-800 disabled:opacity-50"
                  >
                    {busyKey === 'ALL' ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                    Terbitkan semua ({pendingEvaluations.length})
                  </button>
                )}
              </div>
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="ui-worksheet min-w-[640px] text-left text-[10.5px]">
                <thead>
                  <tr>
                    <th className="px-2 py-2">Karyawan</th>
                    <th className="px-2 py-2 text-center">KPI</th>
                    <th className="px-2 py-2 text-center">Telat</th>
                    <th className="px-2 py-2 text-center">Alpha</th>
                    <th className="px-2 py-2 text-center">Lupa Out</th>
                    <th className="px-2 py-2">Rekomendasi Sistem</th>
                    <th className="px-2 py-2 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {evaluations.map((evaluation) => {
                    const isPending = pendingEvaluations.some((item) => item.staffId === evaluation.staffId);
                    const warningExists = warningKeys.has(warningKey(evaluation.staffId, month, evaluation.suggestedLevel));
                    return (
                      <tr key={evaluation.staffId}>
                        <td className="px-2 py-2">
                          <p className="font-bold text-[var(--text-primary)]">{evaluation.staffName}</p>
                          <p className="text-[9px] font-semibold text-[var(--text-tertiary)]">Hadir {evaluation.metrics.presentDays} hari · skor {evaluation.kpi.score}</p>
                        </td>
                        <td className="px-2 py-2 text-center">
                          <span className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-black ring-1 ring-inset ${kpiTone(evaluation.kpi.tone)}`}>{evaluation.kpi.label}</span>
                        </td>
                        <td className="px-2 py-2 text-center tabular-nums">{evaluation.metrics.lateCount}×<span className="block text-[9px] text-[var(--text-tertiary)]">{evaluation.metrics.lateMinutes} mnt</span></td>
                        <td className="px-2 py-2 text-center tabular-nums">{evaluation.metrics.absentCount}</td>
                        <td className="px-2 py-2 text-center tabular-nums">{evaluation.metrics.missingClockOut}</td>
                        <td className="px-2 py-2">
                          {evaluation.suggestedLevel > 0 ? (
                            <>
                              <p className="font-black text-rose-700">{evaluation.suggestedCode}</p>
                              <p className="mt-0.5 max-w-64 truncate text-[9px] font-semibold text-[var(--text-tertiary)]" title={describeDisciplineTrigger(evaluation)}>{describeDisciplineTrigger(evaluation)}</p>
                            </>
                          ) : <span className="text-[10px] font-bold text-emerald-700">Sesuai aturan</span>}
                        </td>
                        <td className="px-2 py-2 text-right">
                          {evaluation.suggestedLevel === 0 ? (
                            <span className="text-[9px] font-bold text-[var(--text-tertiary)]">—</span>
                          ) : warningExists ? (
                            <span className="inline-flex items-center gap-1 text-[9px] font-black text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> Terbit</span>
                          ) : (
                            <button
                              type="button" disabled={busyKey === warningKey(evaluation.staffId, month, evaluation.suggestedLevel) || !disciplineReady || loadingMonth || loadedMonth !== month}
                              onClick={() => void issueOne(evaluation)}
                              className="rounded-lg bg-rose-700 px-2.5 py-1.5 text-[9.5px] font-black text-white hover:bg-rose-800 disabled:opacity-50"
                            >
                              Terbitkan {evaluation.suggestedCode}
                            </button>
                          )}
                          {isPending && evaluation.suggestedLevel > 0 && !warningExists && (
                            <p className="mt-1 text-[8.5px] font-bold text-amber-700">menunggu diterbitkan</p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {evaluations.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-[11px] font-semibold text-[var(--text-tertiary)]">Belum ada karyawan aktif untuk dievaluasi.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[9.5px] font-semibold leading-snug text-[var(--text-tertiary)]">
              KPI: skor 100 − (4×telat) − (menit telat/10) − (12×alpha) − (6×lupa clock-out). Level tertinggi yang memenuhi ambang dipakai untuk peringatan.
              {loadingMonth || loadedMonth !== month ? ' Memuat data absensi bulan ini…' : ''}
              {!scheduleReady ? ' Memuat jadwal shift bulan ini…' : ''}
              {monthLoadFailed ? ' Data absensi bulan ini gagal dimuat — evaluasi memakai data yang tersedia (30 hari terakhir). Coba Segarkan.' : ''}
            </p>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-[var(--text-primary)]">{canManage ? 'Riwayat & Tindak Lanjut Peringatan' : 'Peringatan Saya'}</h3>
            <p className="mt-0.5 text-[10.5px] font-semibold text-[var(--text-tertiary)]">
              {canManage ? 'Tinjau peringatan aktif, selesaikan, atau cabut akses / putus kerja dengan konfirmasi.' : 'Peringatan yang diterbitkan sistem untuk Anda.'}
            </p>
          </div>
          <button type="button" onClick={() => setShowAllWarnings((value) => !value)} className="rounded-lg border border-[var(--panel-border)] bg-white px-2.5 py-1.5 text-[10px] font-black text-[var(--text-secondary)]">
            {showAllWarnings ? 'Tampilkan bulan ini' : 'Tampilkan semua periode'}
          </button>
        </div>

        <div className="mt-3 space-y-2">
          {visibleWarnings.length === 0 && (
            <p className="rounded-xl bg-[var(--surface-secondary)] p-5 text-center text-[11px] font-bold text-[var(--text-tertiary)]">
              Belum ada peringatan disiplin pada periode ini.
            </p>
          )}
          {visibleWarnings.map((warning) => {
            const isOwn = warning.user_id === activeUser.id;
            return (
              <div key={warning.id} className="rounded-xl border border-[var(--panel-border)] bg-white p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-extrabold text-[var(--text-primary)]">
                      <span className="mr-1.5 rounded bg-slate-900 px-1.5 py-0.5 text-[9px] font-black text-white">{warning.code}</span>
                      {canManage && <span className="mr-1.5 font-black text-emerald-800">{warning.staffName || warning.user_id}</span>}
                      {warning.title}
                    </p>
                    <p className="mt-0.5 text-[9.5px] font-bold text-[var(--text-tertiary)]">
                      Periode {warning.period} · diterbitkan {new Date(warning.issued_at).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                      {warning.recommended_action && warning.recommended_action !== 'NONE' ? ` · saran: ${warning.recommended_action === 'TERMINATE' ? 'putus kerja' : 'cabut akses'}` : ''}
                    </p>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-[9px] font-black ring-1 ring-inset ${statusBadge(warning.status)}`}>{statusLabel(warning.status)}</span>
                </div>
                <p className="mt-1.5 text-[11px] font-semibold leading-relaxed text-slate-700">{warning.message}</p>
                {warning.consequence && <p className="mt-1 text-[10px] font-bold text-rose-700">Konsekuensi: {warning.consequence}</p>}
                {warning.resolution_note && <p className="mt-1 text-[10px] font-semibold text-emerald-700">Catatan: {warning.resolution_note}</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {isOwn && warning.status === 'ACTIVE' && (
                    <button type="button" disabled={busyKey === warning.id} onClick={() => void acknowledge(warning)} className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-2.5 py-1.5 text-[9.5px] font-black text-white hover:bg-rose-800 disabled:opacity-50">
                      <CheckCircle2 className="h-3 w-3" /> Saya mengerti
                    </button>
                  )}
                  {canManage && warning.status !== 'RESOLVED' && warning.status !== 'REVOKED' && (
                    <>
                      <button type="button" disabled={busyKey === warning.id} onClick={() => void updateWarning(warning, 'RESOLVE')} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[9.5px] font-black text-emerald-800 hover:bg-emerald-100 disabled:opacity-50">
                        <ClipboardCheck className="h-3 w-3" /> Tandai selesai
                      </button>
                      <button type="button" disabled={busyKey === warning.id} onClick={() => void updateWarning(warning, 'REVOKE_ACCESS')} className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[9.5px] font-black text-amber-900 hover:bg-amber-100 disabled:opacity-50">
                        <Ban className="h-3 w-3" /> Cabut akses
                      </button>
                      <button type="button" disabled={busyKey === warning.id} onClick={() => void updateWarning(warning, 'TERMINATE')} className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[9.5px] font-black text-rose-800 hover:bg-rose-100 disabled:opacity-50">
                        <UserX className="h-3 w-3" /> Putus kerja
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {canManage && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)]/60 px-3 py-2 text-[9.5px] font-semibold text-[var(--text-tertiary)]">
          <Award className="h-3.5 w-3.5" /> Evaluasi memakai data absensi {month} ({evaluationRecords.length.toLocaleString('id-ID')} record) + izin disetujui + hari kerja. Cabut akses/putus kerja hanya berjalan setelah Anda konfirmasi.
        </div>
      )}
    </div>
  );
};
