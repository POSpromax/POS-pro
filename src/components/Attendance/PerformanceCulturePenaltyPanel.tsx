import React, { useMemo, useState } from 'react';
import { Award, BellRing, CheckCircle2, Plus, RotateCcw, ShieldAlert, Sparkles, XCircle } from 'lucide-react';
import type { Branch, UserAccount } from '../../types/pos';
import {
  addHrPenalty,
  saveHrPerformanceReview,
  updateHrPenaltyStatus,
  type HrPenaltyRecord,
  type HrPerformanceReviewRecord,
} from '../../services/hrService';
import {
  computePerformanceGrade,
  DEFAULT_PENALTY_CATALOG,
  gradeBadgeStyle,
  type PenaltyCatalogItem,
} from '../../utils/hrPerformance';

interface PerformanceCulturePenaltyPanelProps {
  staffAccounts: UserAccount[];
  currentBranch: Branch;
  canManage: boolean;
  period: string;
  onPeriodChange: (period: string) => void;
  penaltyCatalog?: PenaltyCatalogItem[];
  penalties: HrPenaltyRecord[];
  performanceReviews: HrPerformanceReviewRecord[];
  penaltiesReady: boolean;
  performanceReady: boolean;
  /** Skor kehadiran 0-100 per staffId dari matriks absensi nyata. */
  attendanceScoreByStaffId: Map<string, number>;
  onRefresh: () => Promise<void> | void;
  onShowToast: (title: string, message: string) => void;
}

const rp = (n: number) => `Rp ${Math.round(n || 0).toLocaleString('id-ID')}`;
const jakartaTodayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

export const PerformanceCulturePenaltyPanel: React.FC<PerformanceCulturePenaltyPanelProps> = ({
  staffAccounts,
  currentBranch,
  canManage,
  period,
  onPeriodChange,
  penaltyCatalog,
  penalties,
  performanceReviews,
  penaltiesReady,
  performanceReady,
  attendanceScoreByStaffId,
  onRefresh,
  onShowToast,
}) => {
  const catalog = penaltyCatalog?.length ? penaltyCatalog : DEFAULT_PENALTY_CATALOG;
  const operationalStaff = useMemo(
    () => staffAccounts.filter((s) => s.isActive !== false && !['OWNER', 'SUPER_OWNER'].includes(s.role)),
    [staffAccounts],
  );

  // ── State Form Penalti Custom ───────────────────────────────────────────────
  const [penStaffId, setPenStaffId] = useState('');
  const [penCategory, setPenCategory] = useState(catalog[0]?.code || 'TIDAK_PAKAI_SERAGAM');
  const [penLabel, setPenLabel] = useState(catalog[0]?.label || 'Tidak Pakai Seragam');
  const [penAmount, setPenAmount] = useState(String(catalog[0]?.defaultAmount ?? 25000));
  const [penPoints, setPenPoints] = useState(String(catalog[0]?.points ?? 8));
  const [penDate, setPenDate] = useState(() => jakartaTodayKey());
  const [penNotes, setPenNotes] = useState('');
  const [penNotify, setPenNotify] = useState(true);
  const [savingPenalty, setSavingPenalty] = useState(false);

  // ── State Modal Penilaian Budaya Kerja & KPI ────────────────────────────────
  const [editingStaff, setEditingStaff] = useState<UserAccount | null>(null);
  const [cleanliness, setCleanliness] = useState(85);
  const [neatness, setNeatness] = useState(85);
  const [hospitality, setHospitality] = useState(85);
  const [sop, setSop] = useState(85);
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewNotify, setReviewNotify] = useState(true);
  const [savingReview, setSavingReview] = useState(false);

  const periodPenalties = useMemo(
    () => penalties.filter((p) => p.period === period),
    [penalties, period],
  );
  const activePenaltyByStaff = useMemo(() => {
    const map = new Map<string, { count: number; amount: number; points: number }>();
    periodPenalties.forEach((p) => {
      if (p.status !== 'ACTIVE') return;
      const prev = map.get(p.user_id) || { count: 0, amount: 0, points: 0 };
      prev.count += 1;
      prev.amount += Number(p.amount || 0);
      prev.points += Number(p.points || 0);
      map.set(p.user_id, prev);
    });
    return map;
  }, [periodPenalties]);

  const reviewByStaff = useMemo(() => {
    const map = new Map<string, HrPerformanceReviewRecord>();
    performanceReviews.filter((r) => r.period === period).forEach((r) => map.set(r.user_id, r));
    return map;
  }, [performanceReviews, period]);

  const handleSelectCatalog = (code: string) => {
    setPenCategory(code);
    const found = catalog.find((c) => c.code === code);
    if (found) {
      setPenLabel(found.code === 'LAINNYA' ? '' : found.label);
      setPenAmount(String(found.defaultAmount));
      setPenPoints(String(found.points));
    }
  };

  const handleAddPenalty = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = penStaffId || operationalStaff[0]?.id || '';
    if (!targetId) {
      onShowToast('Pilih Staff', 'Belum ada staff operasional yang dipilih.');
      return;
    }
    const cleanLabel = penLabel.trim();
    if (!cleanLabel) {
      onShowToast('Jenis Penalti Kosong', 'Isi keterangan jenis penalti terlebih dahulu.');
      return;
    }
    setSavingPenalty(true);
    try {
      await addHrPenalty({
        branchId: currentBranch.id,
        userId: targetId,
        period,
        occurredDate: penDate,
        category: penCategory,
        label: cleanLabel,
        amount: Math.max(0, Math.round(Number(penAmount) || 0)),
        points: Math.max(0, Math.min(50, Math.round(Number(penPoints) || 0))),
        notes: penNotes.trim(),
        notifyEmployee: penNotify,
      });
      setPenNotes('');
      await onRefresh();
      onShowToast('Penalti Dicatat', `${cleanLabel} tersimpan & otomatis masuk potongan Payroll periode ${period}.`);
    } catch (err) {
      onShowToast('Gagal Mencatat Penalti', err instanceof Error ? err.message : 'Coba lagi sebentar.');
    } finally {
      setSavingPenalty(false);
    }
  };

  const handleTogglePenalty = async (item: HrPenaltyRecord) => {
    try {
      await updateHrPenaltyStatus({
        branchId: currentBranch.id,
        penaltyId: item.id,
        penaltyStatus: item.status === 'ACTIVE' ? 'WAIVED' : 'ACTIVE',
      });
      await onRefresh();
      onShowToast(
        item.status === 'ACTIVE' ? 'Penalti Dibatalkan' : 'Penalti Diaktifkan',
        `${item.staffName || 'Staff'} · ${item.label}`,
      );
    } catch (err) {
      onShowToast('Gagal Memperbarui Penalti', err instanceof Error ? err.message : 'Coba lagi.');
    }
  };

  const openEvaluation = (staff: UserAccount) => {
    const existing = reviewByStaff.get(staff.id);
    setEditingStaff(staff);
    setCleanliness(existing?.cleanliness_score ?? 85);
    setNeatness(existing?.neatness_score ?? 85);
    setHospitality(existing?.hospitality_score ?? 85);
    setSop(existing?.sop_score ?? 85);
    setReviewNotes(existing?.notes || '');
    setReviewNotify(true);
  };

  const editingAttendanceScore = editingStaff ? (attendanceScoreByStaffId.get(editingStaff.id) ?? 100) : 100;
  const editingPenaltyPoints = editingStaff ? (activePenaltyByStaff.get(editingStaff.id)?.points || 0) : 0;
  const previewGrade = useMemo(
    () =>
      computePerformanceGrade({
        attendanceScore: editingAttendanceScore,
        cleanlinessScore: cleanliness,
        neatnessScore: neatness,
        hospitalityScore: hospitality,
        sopScore: sop,
        penaltyPoints: editingPenaltyPoints,
      }),
    [editingAttendanceScore, cleanliness, neatness, hospitality, sop, editingPenaltyPoints],
  );

  const handleSaveReview = async () => {
    if (!editingStaff) return;
    setSavingReview(true);
    try {
      await saveHrPerformanceReview({
        branchId: currentBranch.id,
        userId: editingStaff.id,
        period,
        attendanceScore: editingAttendanceScore,
        cleanlinessScore: cleanliness,
        neatnessScore: neatness,
        hospitalityScore: hospitality,
        sopScore: sop,
        notes: reviewNotes.trim(),
        notifyEmployee: reviewNotify,
      });
      await onRefresh();
      onShowToast(
        'Grade Kinerja Disimpan',
        `${editingStaff.name}: ${previewGrade.label} (${previewGrade.totalScore}/100)${reviewNotify ? ' · Notif terkirim ke absen staff' : ''}`,
      );
      setEditingStaff(null);
    } catch (err) {
      onShowToast('Gagal Menyimpan Evaluasi', err instanceof Error ? err.message : 'Coba lagi.');
    } finally {
      setSavingReview(false);
    }
  };

  const totalActivePenaltyRp = periodPenalties
    .filter((p) => p.status === 'ACTIVE')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const periodReviewsList = useMemo(
    () => performanceReviews.filter((r) => r.period === period),
    [performanceReviews, period],
  );
  const gradeACount = periodReviewsList.filter((r) => r.discipline_grade === 'A').length;
  const avgScore = periodReviewsList.length
    ? Math.round(periodReviewsList.reduce((sum, r) => sum + Number(r.total_score || 0), 0) / periodReviewsList.length)
    : null;

  return (
    <div className="space-y-4">
      {(!penaltiesReady || !performanceReady) && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs font-semibold text-amber-800">
          Migrasi database <code>202701020085_hr_penalties_and_kpi_culture.sql</code> belum diterapkan di Supabase. Terapkan migrasi tersebut agar pencatatan penalti custom (seragam/SOP) dan penilaian budaya kerja tersimpan permanen.
        </div>
      )}

      {/* Header Periode & Ringkasan */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--panel-border)] bg-white p-4 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-[var(--primary)]" />
            <h3 className="text-sm font-black text-[var(--text-primary)]">KPI Budaya Kerja, Grade Disiplin & Penalti Operasional</h3>
          </div>
          <p className="mt-0.5 text-[11px] font-semibold text-[var(--text-tertiary)]">
            Nilai Kebersihan, Kerapihan, Hospitality & SOP untuk membentuk Grade A–D, plus penalti (seperti Tidak Pakai Seragam) yang otomatis memotong Payroll & terkirim ke layar absen masing-masing staff.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            value={period}
            onChange={(e) => onPeriodChange(e.target.value)}
            className="rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] px-3 py-1.5 text-xs font-bold text-[var(--text-primary)]"
          />
        </div>
      </div>

      {/* Ringkasan KPI 4 Kartu */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-[var(--panel-border)] bg-white px-4 py-3 shadow-xs">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-tertiary)]">Sudah Dinilai</p>
          <p className="mt-1 font-mono text-lg font-black tabular-nums text-[var(--text-primary)]">
            {periodReviewsList.length} <span className="text-xs font-semibold text-[var(--text-tertiary)]">/ {operationalStaff.length} staff</span>
          </p>
        </div>
        <div className="rounded-2xl border border-[var(--panel-border)] bg-white px-4 py-3 shadow-xs">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-tertiary)]">Rata-rata Skor</p>
          <p className="mt-1 font-mono text-lg font-black tabular-nums text-sky-700">
            {avgScore != null ? `${avgScore} / 100` : '—'}
          </p>
        </div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 shadow-xs">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Grade A (Teladan)</p>
          <p className="mt-1 font-mono text-lg font-black tabular-nums text-emerald-800">{gradeACount} staff</p>
        </div>
        <div className="rounded-2xl border border-rose-200 bg-rose-50/50 px-4 py-3 shadow-xs">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-rose-700">Total Penalti Aktif</p>
          <p className="mt-1 font-mono text-lg font-black tabular-nums text-rose-800">{rp(totalActivePenaltyRp)}</p>
        </div>
      </div>

      {/* 1. Matriks Grade Disiplin & Budaya Kerja */}
      <div className="rounded-2xl border border-[var(--panel-border)] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-black uppercase tracking-wider text-[var(--text-primary)]">
            Rapor Budaya Kerja & Grade Disiplin ({period})
          </p>
          <span className="text-[10.5px] font-semibold text-[var(--text-tertiary)]">
            Bobot: Kehadiran 35% · Kebersihan 20% · Kerapihan 15% · Hospitality 20% · SOP 10% − Poin Penalti
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--panel-border)] text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">
                <th className="py-2 pr-3">Karyawan</th>
                <th className="px-2 py-2 text-center">Kehadiran</th>
                <th className="px-2 py-2 text-center">Kebersihan</th>
                <th className="px-2 py-2 text-center">Kerapihan</th>
                <th className="px-2 py-2 text-center">Hospitality</th>
                <th className="px-2 py-2 text-center">SOP</th>
                <th className="px-2 py-2 text-center">Penalti</th>
                <th className="px-2 py-2 text-center">Skor & Grade</th>
                {canManage && <th className="py-2 pl-2 text-right">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--panel-border)]">
              {operationalStaff.map((staff) => {
                const review = reviewByStaff.get(staff.id);
                const attScore = attendanceScoreByStaffId.get(staff.id) ?? 100;
                const pen = activePenaltyByStaff.get(staff.id) || { count: 0, amount: 0, points: 0 };
                const liveResult = computePerformanceGrade({
                  attendanceScore: review?.attendance_score ?? attScore,
                  cleanlinessScore: review?.cleanliness_score ?? 80,
                  neatnessScore: review?.neatness_score ?? 80,
                  hospitalityScore: review?.hospitality_score ?? 80,
                  sopScore: review?.sop_score ?? 80,
                  penaltyPoints: pen.points,
                });
                const grade = review?.discipline_grade || liveResult.grade;
                const totalScore = review?.total_score ?? liveResult.totalScore;
                return (
                  <tr key={staff.id} className="hover:bg-[var(--surface-secondary)]/50">
                    <td className="py-2.5 pr-3">
                      <p className="font-bold text-[var(--text-primary)]">{staff.name}</p>
                      <p className="text-[10px] font-semibold text-[var(--text-tertiary)]">{staff.role}</p>
                    </td>
                    <td className="px-2 py-2.5 text-center font-mono font-bold text-slate-700">{attScore}</td>
                    <td className="px-2 py-2.5 text-center font-mono font-semibold text-slate-700">{review ? review.cleanliness_score : '—'}</td>
                    <td className="px-2 py-2.5 text-center font-mono font-semibold text-slate-700">{review ? review.neatness_score : '—'}</td>
                    <td className="px-2 py-2.5 text-center font-mono font-semibold text-slate-700">{review ? review.hospitality_score : '—'}</td>
                    <td className="px-2 py-2.5 text-center font-mono font-semibold text-slate-700">{review ? review.sop_score : '—'}</td>
                    <td className="px-2 py-2.5 text-center">
                      {pen.count > 0 ? (
                        <span className="inline-flex flex-col items-center rounded-lg bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold text-rose-700">
                          <span>{pen.count}x · {rp(pen.amount)}</span>
                          <span className="text-[9px] font-bold">-{pen.points} poin</span>
                        </span>
                      ) : (
                        <span className="text-[10px] font-semibold text-emerald-600">Bersih</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-black ${gradeBadgeStyle(grade)}`}>
                        Grade {grade} · {totalScore}
                      </span>
                      {review?.notified_at && (
                        <span className="mt-0.5 block text-[9px] font-semibold text-emerald-600">✓ Notif terkirim</span>
                      )}
                    </td>
                    {canManage && (
                      <td className="py-2.5 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => openEvaluation(staff)}
                          className="inline-flex items-center gap-1 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary-soft)] px-2.5 py-1.5 text-[11px] font-extrabold text-[var(--primary-text)] hover:bg-[var(--primary)] hover:text-white cursor-pointer transition-colors"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {review ? 'Ubah Nilai' : 'Nilai & Kirim'}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Form & Riwayat Penalti Operasional (Seragam, Atribut, SOP, dll.) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {canManage && (
          <form onSubmit={handleAddPenalty} className="space-y-3 rounded-2xl border border-[var(--panel-border)] bg-white p-4 lg:col-span-5">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-rose-600" />
              <h4 className="text-xs font-black uppercase tracking-wider text-[var(--text-primary)]">Catat Penalti Pelanggaran</h4>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Karyawan</label>
                <select
                  value={penStaffId || operationalStaff[0]?.id || ''}
                  onChange={(e) => setPenStaffId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-bold text-[var(--text-primary)]"
                >
                  {operationalStaff.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.role})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Tanggal Kejadian</label>
                <input
                  type="date"
                  value={penDate}
                  onChange={(e) => setPenDate(e.target.value)}
                  className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-bold text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Jenis Penalti</label>
              <select
                value={penCategory}
                onChange={(e) => handleSelectCatalog(e.target.value)}
                className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-bold text-[var(--text-primary)]"
              >
                {catalog.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label} {item.defaultAmount > 0 ? `(${rp(item.defaultAmount)})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Keterangan / Nama Penalti</label>
              <input
                type="text"
                value={penLabel}
                onChange={(e) => setPenLabel(e.target.value)}
                placeholder="Mis. Tidak Pakai Seragam Outlet"
                className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Potongan Gaji (Rp)</label>
                <input
                  type="number"
                  min={0}
                  step={5000}
                  value={penAmount}
                  onChange={(e) => setPenAmount(e.target.value)}
                  className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-mono font-bold text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Pengurang Grade (Poin)</label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={penPoints}
                  onChange={(e) => setPenPoints(e.target.value)}
                  className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-mono font-bold text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Catatan Tambahan (Opsional)</label>
              <input
                type="text"
                value={penNotes}
                onChange={(e) => setPenNotes(e.target.value)}
                placeholder="Mis. Shift pagi tidak memakai baju seragam Bakso Ujo"
                className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)]"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-[11px] font-bold text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={penNotify}
                onChange={(e) => setPenNotify(e.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              <BellRing className="h-3.5 w-3.5 text-amber-600" />
              Kirim notifikasi penalti ke absen karyawan
            </label>

            <button
              type="submit"
              disabled={savingPenalty}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {savingPenalty ? 'Menyimpan...' : 'Simpan Penalti & Sinkron ke Payroll'}
            </button>
          </form>
        )}

        <div className={`rounded-2xl border border-[var(--panel-border)] bg-white p-4 ${canManage ? 'lg:col-span-7' : 'lg:col-span-12'}`}>
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-[var(--text-primary)]">
              Daftar Penalti Periode {period} ({periodPenalties.length})
            </h4>
            <span className="text-[10.5px] font-semibold text-[var(--text-tertiary)]">
              Penalti AKTIF otomatis dipotong saat Finalisasi Payroll
            </span>
          </div>

          {periodPenalties.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--panel-border)] p-6 text-center text-xs font-semibold text-[var(--text-tertiary)]">
              Belum ada catatan penalti pelanggaran pada periode {period}.
            </div>
          ) : (
            <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1">
              {periodPenalties.map((item) => (
                <div
                  key={item.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 ${
                    item.status === 'ACTIVE' ? 'border-rose-200 bg-rose-50/40' : 'border-slate-200 bg-slate-50 opacity-70'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-extrabold text-[var(--text-primary)]">{item.staffName || 'Staff'}</span>
                      <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-slate-600 ring-1 ring-slate-200">
                        {item.occurred_date}
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                        item.status === 'ACTIVE' ? 'bg-rose-100 text-rose-700' : 'bg-slate-200 text-slate-600 line-through'
                      }`}>
                        {item.label}
                      </span>
                    </div>
                    {item.notes && (
                      <p className="mt-1 text-[11px] font-medium text-[var(--text-secondary)]">{item.notes}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-right">
                      <p className="font-mono text-xs font-black text-rose-700">-{rp(item.amount)}</p>
                      <p className="text-[10px] font-bold text-slate-500">-{item.points} poin grade</p>
                    </div>
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => void handleTogglePenalty(item)}
                        className="rounded-lg border border-[var(--panel-border)] bg-white px-2 py-1 text-[10px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                        title={item.status === 'ACTIVE' ? 'Bebaskan / batalkan penalti' : 'Aktifkan kembali penalti'}
                      >
                        {item.status === 'ACTIVE' ? <XCircle className="h-3.5 w-3.5 text-slate-500" /> : <RotateCcw className="h-3.5 w-3.5 text-emerald-600" />}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modal Penilaian Budaya Kerja & Grade Disiplin */}
      {editingStaff && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--panel-border)] bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-[var(--primary)]">Evaluasi Budaya Kerja & KPI · {period}</p>
                <h3 className="text-base font-black text-[var(--text-primary)]">{editingStaff.name}</h3>
                <p className="text-[11px] font-semibold text-[var(--text-tertiary)]">
                  Kehadiran Otomatis: <span className="font-bold text-slate-700">{editingAttendanceScore}/100</span>
                  {editingPenaltyPoints > 0 && <span className="ml-2 text-rose-600">· Penalti Aktif: -{editingPenaltyPoints} poin</span>}
                </p>
              </div>
              <span className={`rounded-full px-3 py-1 text-xs font-black ${gradeBadgeStyle(previewGrade.grade)}`}>
                {previewGrade.label} ({previewGrade.totalScore})
              </span>
            </div>

            <div className="space-y-3">
              {[
                { label: 'Kebersihan (Area & Peralatan · 20%)', value: cleanliness, set: setCleanliness },
                { label: 'Kerapihan (Seragam & Penampilan · 15%)', value: neatness, set: setNeatness },
                { label: 'Hospitality (Keramahan & Layanan · 20%)', value: hospitality, set: setHospitality },
                { label: 'Kepatuhan SOP & Kerja Tim (10%)', value: sop, set: setSop },
              ].map((metric) => (
                <div key={metric.label} className="rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)]/50 p-3">
                  <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-[var(--text-primary)]">
                    <span>{metric.label}</span>
                    <span className="font-mono text-sm font-black text-[var(--primary)]">{metric.value}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={metric.value}
                    onChange={(e) => metric.set(Number(e.target.value))}
                    className="w-full accent-[var(--primary)]"
                  />
                </div>
              ))}
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-[var(--text-tertiary)]">Catatan Pembinaan / Apresiasi</label>
              <textarea
                rows={2}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Mis. Pertahankan keramahan ke pelanggan dan pastikan seragam lengkap saat opening."
                className="w-full rounded-xl border border-[var(--panel-border)] bg-white px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={reviewNotify}
                onChange={(e) => setReviewNotify(e.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Kirim notifikasi Grade & Rapor Kinerja ke layar absen {editingStaff.name}
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingStaff(null)}
                className="rounded-xl border border-[var(--panel-border)] bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={savingReview}
                onClick={() => void handleSaveReview()}
                className="rounded-xl bg-[var(--primary)] px-4 py-2 text-xs font-extrabold text-white shadow-sm hover:opacity-95 disabled:opacity-50 cursor-pointer"
              >
                {savingReview ? 'Menyimpan...' : 'Simpan Grade & Kirim Notif'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
