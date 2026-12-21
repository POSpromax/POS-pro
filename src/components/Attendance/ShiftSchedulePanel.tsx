import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, CalendarRange, Check, ChevronLeft, ChevronRight, Clock3, Plus, RefreshCw, Save, Sparkles, Trash2, X } from 'lucide-react';
import {
  deleteShiftAssignment,
  deleteShiftTemplate,
  loadSchedule,
  reviewShiftSwap,
  saveShiftAssignments,
  saveShiftTemplate,
  type AssignmentInput,
  type ScheduleData,
  type ShiftAssignment,
  type ShiftTemplate,
} from '../../services/scheduleService';
import { buildAutoShiftPlan } from '../../utils/autoShiftPlan';

/**
 * Editor jadwal per tanggal: baris = karyawan, kolom = 7 hari.
 * Setiap sel bisa memakai template shift cabang (PAGI/SIANG/SORE), jam manual,
 * atau OFF. Karena penugasan menyimpan cabang, karyawan yang sama bisa
 * dijadwalkan rolling ke cabang lain pada hari lain (kelola keanggotaan cabang
 * di menu Karyawan).
 */

interface Props {
  branchId: string;
  branchName: string;
  canManage: boolean;
  onShowToast: (title: string, message: string) => void;
}

const DAY_LABELS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

const toIso = (date: Date) => date.toISOString().slice(0, 10);
const parseIso = (iso: string) => new Date(`${iso}T00:00:00`);
const addDays = (iso: string, days: number) => {
  const date = parseIso(iso);
  date.setDate(date.getDate() + days);
  return toIso(date);
};
const mondayOf = (iso: string) => {
  const date = parseIso(iso);
  const day = date.getDay(); // 0 = Minggu
  date.setDate(date.getDate() - ((day + 6) % 7));
  return toIso(date);
};
const dayNumber = (iso: string) => parseIso(iso).getDate();
const monthShort = (iso: string) => MONTH_LABELS[parseIso(iso).getMonth()];
const formatDate = (iso: string) => `${dayNumber(iso)} ${monthShort(iso)}`;
const timeLabel = (time: string) => String(time || '').slice(0, 5);

interface EditorState {
  userId: string;
  workDate: string;
  templateId: string;
  startsAt: string;
  endsAt: string;
  label: string;
  status: ShiftAssignment['status'];
  note: string;
}

export const ShiftSchedulePanel: React.FC<Props> = ({ branchId, branchName, canManage, onShowToast }) => {
  const today = toIso(new Date());
  const [weekStart, setWeekStart] = useState(() => mondayOf(today));
  const [data, setData] = useState<ScheduleData | null>(null);
  const [loading, setLoading] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [templateDraft, setTemplateDraft] = useState({ name: '', startsAt: '08:00', endsAt: '16:00', graceMinutes: 0 });
  const [showTemplateForm, setShowTemplateForm] = useState(false);
  // Callback toast dari parent bisa berubah identitas tiap render App. Simpan di
  // ref agar `load` stabil dan tidak memicu tarikan jaringan berulang.
  const toastRef = useRef(onShowToast);
  useEffect(() => { toastRef.current = onShowToast; }, [onShowToast]);

  const dates = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(weekStart, index)),
    [weekStart],
  );
  const assignmentMap = useMemo(() => {
    const map = new Map<string, ShiftAssignment>();
    (data?.assignments || []).forEach((item) => map.set(`${item.user_id}|${item.work_date}`, item));
    return map;
  }, [data?.assignments]);
  const pendingSwaps = (data?.swapRequests || []).filter((item) => item.status === 'PENDING');

  const load = useCallback(async () => {
    if (!branchId) return;
    setLoading(true);
    try {
      const result = await loadSchedule({ branchId, from: dates[0], to: dates[6] });
      setData(result);
    } catch (error) {
      toastRef.current('Jadwal Tidak Dapat Dimuat', error instanceof Error ? error.message : 'Coba lagi sebentar.');
    } finally {
      setLoading(false);
    }
  }, [branchId, dates]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onRefresh = () => { void load(); };
    window.addEventListener("hr:refresh", onRefresh);
    return () => window.removeEventListener("hr:refresh", onRefresh);
  }, [load]);
  // Auto-sinkron: saat pengguna kembali dari tab jendela lain (mis. setelah
  // mengubah jam/hari kerja di Pengaturan Karyawan), muat ulang daftar & jadwal.
  useEffect(() => {
    const onWake = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [load]);

  const openEditor = (userId: string, workDate: string, existing?: ShiftAssignment) => {
    const fallbackTemplate = data?.templates?.[0];
    // Sel kosong sudah terisi otomatis dari Pengaturan Karyawan; editor dimulai
    // dari jam pengaturan itu (bukan template) agar override terasa natural.
    const staffInfo = data?.staff.find((item) => item.userId === userId);
    const auto = existing ? null : buildAutoShiftPlan(staffInfo, workDate);
    const autoActive = auto?.status === 'SCHEDULED';
    setEditor({
      userId,
      workDate,
      templateId: existing?.template_id || (!autoActive ? fallbackTemplate?.id || '' : ''),
      startsAt: existing ? timeLabel(existing.starts_at) : autoActive ? auto.startsAt : fallbackTemplate ? timeLabel(fallbackTemplate.starts_at) : '08:00',
      endsAt: existing ? timeLabel(existing.ends_at) : autoActive ? auto.endsAt : fallbackTemplate ? timeLabel(fallbackTemplate.ends_at) : '16:00',
      label: existing?.label || (autoActive ? auto.label : fallbackTemplate?.name || 'PAGI'),
      status: existing?.status || 'SCHEDULED',
      note: existing?.note || '',
    });
  };

  const applyTemplate = (template: ShiftTemplate | undefined) => {
    if (!editor || !template) return;
    setEditor({
      ...editor,
      templateId: template.id,
      startsAt: timeLabel(template.starts_at),
      endsAt: timeLabel(template.ends_at),
      label: template.name,
    });
  };

  const saveEditor = async () => {
    if (!editor) return;
    if (editor.status !== 'OFF' && (!editor.startsAt || !editor.endsAt || editor.startsAt === editor.endsAt)) {
      onShowToast('Jam Belum Lengkap', 'Isi jam mulai dan selesai yang berbeda (format 24 jam).');
      return;
    }
    setSaving(true);
    try {
      const startsAt = editor.status === 'OFF' ? '00:00' : editor.startsAt;
      const endsAt = editor.status === 'OFF' ? '00:00' : editor.endsAt;
      const assignment: AssignmentInput = {
        userId: editor.userId,
        workDate: editor.workDate,
        startsAt,
        endsAt,
        templateId: editor.templateId || null,
        label: editor.status === 'OFF' ? 'OFF' : editor.label || null,
        status: editor.status,
        note: editor.note || null,
      };
      await saveShiftAssignments({ branchId, assignments: [assignment] });
      onShowToast('Jadwal Disimpan', `${dateLabel(editor.workDate)} diperbarui untuk ${staffName(editor.userId)}.`);
      setEditor(null);
      await load();
    } catch (error) {
      onShowToast('Jadwal Gagal Disimpan', error instanceof Error ? error.message : 'Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const removeAssignment = async () => {
    if (!editor) return;
    const existing = assignmentMap.get(`${editor.userId}|${editor.workDate}`);
    if (!existing) { setEditor(null); return; }
    setSaving(true);
    try {
      await deleteShiftAssignment({ branchId, assignmentId: existing.id });
      onShowToast('Jadwal Manual Dihapus', `${dateLabel(editor.workDate)} kembali memakai jadwal otomatis dari Pengaturan Karyawan (bila tersedia).`);
      setEditor(null);
      await load();
    } catch (error) {
      onShowToast('Jadwal Gagal Dihapus', error instanceof Error ? error.message : 'Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const addTemplate = async () => {
    setSaving(true);
    try {
      await saveShiftTemplate({
        branchId,
        name: templateDraft.name.trim(),
        startsAt: templateDraft.startsAt,
        endsAt: templateDraft.endsAt,
        graceMinutes: Number(templateDraft.graceMinutes) || 0,
      });
      setShowTemplateForm(false);
      setTemplateDraft({ name: '', startsAt: '08:00', endsAt: '16:00', graceMinutes: 0 });
      onShowToast('Shift Ditambahkan', 'Template shift baru siap dipakai di jadwal.');
      await load();
    } catch (error) {
      onShowToast('Shift Gagal Ditambahkan', error instanceof Error ? error.message : 'Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const decideSwap = async (requestId: string, decision: 'APPROVED' | 'REJECTED') => {
    setSaving(true);
    try {
      await reviewShiftSwap({ branchId, requestId, decision });
      onShowToast(decision === 'APPROVED' ? 'Tukar Shift Disetujui' : 'Tukar Shift Ditolak', 'Jadwal kedua karyawan sudah diperbarui.');
      await load();
    } catch (error) {
      onShowToast('Tukar Shift Gagal Diproses', error instanceof Error ? error.message : 'Coba lagi.');
    } finally {
      setSaving(false);
    }
  };

  const staffName = (userId: string) => data?.staff.find((item) => item.userId === userId)?.name || 'Karyawan';
  const dateLabel = (iso: string) => `${DAY_LABELS[(parseIso(iso).getDay() + 6) % 7]} ${formatDate(iso)}`;
  const autoStaffCount = (data?.staff || []).filter((staff) => Boolean(staff.shiftStart && staff.shiftEnd && staff.workDays?.length)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-3">
        <div className="flex items-center gap-2">
          <CalendarRange className="h-4 w-4 text-[var(--primary-hover)]" />
          <div>
            <p className="text-sm font-bold text-[var(--text-primary)]">Jadwal Shift per Hari</p>
            <p className="text-[11px] font-semibold text-[var(--text-tertiary)]">{branchName} · {formatDate(dates[0])} – {formatDate(dates[6])} {dates[6].slice(0, 4)}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded-xl border border-[var(--panel-border)] bg-white p-2 text-[var(--text-secondary)] hover:text-[var(--primary-text)] disabled:opacity-50"
            aria-label="Sinkronkan ulang dari pengaturan karyawan"
            title="Sinkronkan ulang dari Pengaturan Karyawan"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button type="button" onClick={() => setWeekStart(addDays(weekStart, -7))} className="rounded-xl border border-[var(--panel-border)] bg-white p-2" aria-label="Minggu sebelumnya"><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" onClick={() => setWeekStart(mondayOf(today))} className="rounded-xl border border-[var(--panel-border)] bg-white px-3 py-2 text-[11px] font-bold">Minggu Ini</button>
          <button type="button" onClick={() => setWeekStart(addDays(weekStart, 7))} className="rounded-xl border border-[var(--panel-border)] bg-white p-2" aria-label="Minggu berikutnya"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-[var(--primary-border)] bg-[var(--primary-soft)]/60 px-3 py-2.5 text-[11px] font-semibold leading-relaxed text-[var(--primary-text)]">
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        {autoStaffCount > 0 ? (
          <span>
            <b>{autoStaffCount} karyawan</b> terisi otomatis dari <b>Pengaturan Karyawan</b> (hari kerja + jam shift).
            Sel bergaris putus-putus = otomatis; klik untuk ubah. Jadwal manual (garis penuh) selalu menang dan tidak tertimpa.
          </span>
        ) : (
          <span>
            Belum ada jam shift di <b>Pengaturan Karyawan</b>. Isi jam &amp; hari kerja di Pengaturan → Karyawan &amp; Shift agar jadwal terisi otomatis.
          </span>
        )}
      </div>

      {canManage && (
        <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-black uppercase tracking-wide text-[var(--text-tertiary)]">Template shift cabang</p>
            <button type="button" onClick={() => setShowTemplateForm((value) => !value)} className="ui-button ui-button-secondary py-1 text-[11px]">
              <Plus className="h-3.5 w-3.5" /> Shift baru
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(data?.templates || []).map((template) => (
              <span key={template.id} className="inline-flex items-center gap-1 rounded-full border border-[var(--panel-border)] bg-white px-2.5 py-1 text-[11px] font-bold">
                {template.name} · {timeLabel(template.starts_at)}–{timeLabel(template.ends_at)}
                <button type="button" onClick={() => void (async () => {
                  try {
                    await deleteShiftTemplate({ branchId, templateId: template.id });
                    await load();
                  } catch (error) {
                    onShowToast('Shift Gagal Dinonaktifkan', error instanceof Error ? error.message : 'Coba lagi.');
                  }
                })()} className="text-rose-500" aria-label={`Nonaktifkan ${template.name}`}><X className="h-3 w-3" /></button>
              </span>
            ))}
            {!data?.templates.length && <span className="text-[11px] text-[var(--text-tertiary)]">Belum ada template.</span>}
          </div>
          {showTemplateForm && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-[10px] font-bold text-[var(--text-tertiary)]">NAMA<input value={templateDraft.name} onChange={(event) => setTemplateDraft({ ...templateDraft, name: event.target.value })} placeholder="PAGI" className="mt-1 block w-24 rounded-lg border border-[var(--panel-border)] px-2 py-1.5 text-xs" /></label>
              <label className="text-[10px] font-bold text-[var(--text-tertiary)]">MULAI<input type="time" value={templateDraft.startsAt} onChange={(event) => setTemplateDraft({ ...templateDraft, startsAt: event.target.value })} className="mt-1 block rounded-lg border border-[var(--panel-border)] px-2 py-1.5 text-xs" /></label>
              <label className="text-[10px] font-bold text-[var(--text-tertiary)]">SELESAI<input type="time" value={templateDraft.endsAt} onChange={(event) => setTemplateDraft({ ...templateDraft, endsAt: event.target.value })} className="mt-1 block rounded-lg border border-[var(--panel-border)] px-2 py-1.5 text-xs" /></label>
              <button type="button" disabled={saving || !templateDraft.name.trim()} onClick={() => void addTemplate()} className="rounded-lg bg-[var(--primary)] px-3 py-2 text-[11px] font-bold text-white disabled:opacity-50">Simpan shift</button>
            </div>
          )}
        </div>
      )}

      <div className="ui-worksheet-card">
        <div className="ui-worksheet-scroll max-h-[64vh] overflow-y-auto">
        <table className="ui-worksheet min-w-[900px] text-left">
          <thead>
            <tr>
              <th className="ui-sticky-col sticky top-0 z-20 px-3.5 py-2.5 text-[10px] font-extrabold uppercase" style={{ zIndex: 24 }}>Karyawan</th>
              {dates.map((date, index) => (
                <th key={date} className={`sticky top-0 z-20 bg-[#f8faf9] px-2 py-2.5 text-center text-[10px] font-extrabold uppercase ${date === today ? 'text-[var(--primary)]' : 'text-[var(--text-secondary)]'}`}>
                  <span className="block">{DAY_LABELS[index]}</span>
                  <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] ${date === today ? 'bg-[var(--primary)] text-white' : 'bg-[var(--surface-secondary)] text-[var(--text-secondary)]'}`}>{dayNumber(date)} {monthShort(date)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.staff || []).map((staff) => (
              <tr key={staff.userId}>
                <td className="ui-sticky-col px-3.5 py-2.5">
                  <p className="text-xs font-bold text-[var(--text-primary)]">{staff.name}</p>
                  <p className="text-[10px] font-semibold uppercase text-[var(--text-tertiary)]">{staff.role}</p>
                </td>
                {dates.map((date) => {
                  const assignment = assignmentMap.get(`${staff.userId}|${date}`);
                  // Bila belum ada assignment manual → jadwal otomatis dari
                  // Pengaturan Karyawan (workDays + shiftStart/shiftEnd).
                  const auto = assignment ? null : buildAutoShiftPlan(staff, date);
                  const autoActive = !assignment && auto?.status === 'SCHEDULED';
                  const off = assignment ? assignment.status === 'OFF' : auto?.status === 'OFF';
                  const hasPlan = Boolean(assignment || auto);
                  const label = assignment ? (off ? 'LIBUR' : assignment.label || 'SHIFT') : auto?.label || '';
                  const startsAt = assignment ? timeLabel(assignment.starts_at) : auto?.startsAt || '';
                  const endsAt = assignment ? timeLabel(assignment.ends_at) : auto?.endsAt || '';
                  return (
                    <td key={date} className="px-1.5 py-1.5 align-top">
                      <button
                        type="button"
                        onClick={() => canManage && openEditor(staff.userId, date, assignment)}
                        className={`w-full rounded-lg border px-1.5 py-2 text-left transition ${assignment
                          ? off
                            ? 'border-slate-200 bg-slate-50 text-slate-400'
                            : 'border-[var(--primary)]/40 bg-[var(--primary-soft)] text-[var(--primary-text)]'
                          : autoActive
                            ? 'border-dashed border-[var(--primary-border)] bg-[var(--primary-soft)]/45 text-[var(--primary-text)] hover:bg-[var(--primary-soft)]'
                            : auto
                              ? 'border-dashed border-slate-200 bg-slate-50/70 text-slate-400 hover:bg-slate-100'
                              : 'border-dashed border-[var(--panel-border)] text-[var(--text-tertiary)] hover:bg-[var(--surface-secondary)]'}`}
                        title={assignment
                          ? `${assignment.label || 'Shift'} ${timeLabel(assignment.starts_at)}–${timeLabel(assignment.ends_at)}${assignment.status === 'OFF' ? ' (LIBUR)' : ''}`
                          : auto
                            ? `Otomatis dari Pengaturan Karyawan: ${auto.label}${auto.status === 'OFF' ? '' : ` ${auto.startsAt}–${auto.endsAt}`} · klik untuk ubah`
                            : 'Atur jadwal'}
                      >
                        {hasPlan ? (
                          <>
                            <span className="block text-[11px] font-black">{off ? 'LIBUR' : label}</span>
                            {!off && (
                              <span className="mt-0.5 flex items-center gap-1 text-[10px] font-semibold">
                                <Clock3 className="h-3 w-3" />{startsAt}–{endsAt}
                              </span>
                            )}
                            {assignment?.status === 'SWAPPED' && <span className="mt-0.5 inline-flex items-center gap-1 rounded bg-white/70 px-1 text-[9px] font-bold"><ArrowLeftRight className="h-2.5 w-2.5" />tukar</span>}
                          </>
                        ) : <span className="block text-center text-[11px] font-bold">+</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            {!data?.staff.length && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-xs font-semibold text-[var(--text-tertiary)]">{loading ? 'Memuat jadwal…' : 'Belum ada karyawan aktif di cabang ini.'}</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </div>

      {canManage && pendingSwaps.length > 0 && (
        <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-3">
          <p className="text-[11px] font-black uppercase tracking-wide text-[var(--text-tertiary)]">Antrean tukar shift · {pendingSwaps.length}</p>
          <div className="mt-2 space-y-2">
            {pendingSwaps.map((request) => (
              <div key={request.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--panel-border)] bg-white p-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold">{staffName(request.requester_user_id)} minta tukar jadwal</p>
                  <p className="text-[11px] text-[var(--text-tertiary)]">{request.reason}</p>
                </div>
                <div className="flex gap-1.5">
                  <button type="button" disabled={saving} onClick={() => void decideSwap(request.id, 'APPROVED')} className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"><Check className="mr-1 inline h-3 w-3" />Setujui</button>
                  <button type="button" disabled={saving} onClick={() => void decideSwap(request.id, 'REJECTED')} className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-[11px] font-bold text-rose-600 disabled:opacity-50">Tolak</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {editor && (
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/40 p-3 sm:items-center">
          <div className="w-full max-w-md rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-bold">{staffName(editor.userId)}</p>
                <p className="text-[11px] font-semibold text-[var(--text-tertiary)]">{dateLabel(editor.workDate)} · {branchName}</p>
              </div>
              <button type="button" onClick={() => setEditor(null)} className="rounded-lg border border-[var(--panel-border)] p-1.5" aria-label="Tutup"><X className="h-4 w-4" /></button>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {(data?.templates || []).map((template) => (
                <button key={template.id} type="button" onClick={() => applyTemplate(template)}
                  className={`rounded-full border px-3 py-1.5 text-[11px] font-bold ${editor.templateId === template.id ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--panel-border)] bg-white'}`}>
                  {template.name}
                </button>
              ))}
              <button type="button" onClick={() => setEditor({ ...editor, templateId: '', label: editor.label, status: 'SCHEDULED' })}
                className={`rounded-full border px-3 py-1.5 text-[11px] font-bold ${!editor.templateId ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--panel-border)] bg-white'}`}>Jam manual</button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="text-[10px] font-bold text-[var(--text-tertiary)]">MULAI<input type="time" value={editor.startsAt} onChange={(event) => setEditor({ ...editor, startsAt: event.target.value })} className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-2.5 text-sm font-bold" /></label>
              <label className="text-[10px] font-bold text-[var(--text-tertiary)]">SELESAI<input type="time" value={editor.endsAt} onChange={(event) => setEditor({ ...editor, endsAt: event.target.value })} className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-2.5 text-sm font-bold" /></label>
            </div>
            <label className="mt-2 block text-[10px] font-bold text-[var(--text-tertiary)]">LABEL<input value={editor.label} maxLength={30} onChange={(event) => setEditor({ ...editor, label: event.target.value })} placeholder="PAGI / SIANG" className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-2.5 text-sm font-bold" /></label>
            <label className="mt-2 block text-[10px] font-bold text-[var(--text-tertiary)]">CATATAN<input value={editor.note} maxLength={200} onChange={(event) => setEditor({ ...editor, note: event.target.value })} placeholder="mis. ganti shift dengan Budi" className="mt-1 w-full rounded-xl border border-[var(--panel-border)] bg-white p-2.5 text-xs" /></label>
            <label className="mt-2 flex items-center gap-2 text-xs font-bold"><input type="checkbox" checked={editor.status === 'OFF'} onChange={(event) => setEditor({ ...editor, status: event.target.checked ? 'OFF' : 'SCHEDULED' })} className="h-4 w-4 accent-[var(--primary)]" />Libur / tidak dijadwalkan</label>

            <div className="mt-4 flex gap-2">
              <button type="button" disabled={saving} onClick={() => void saveEditor()} className="flex-1 rounded-xl bg-[var(--primary)] px-3 py-2.5 text-xs font-bold text-white disabled:opacity-50"><Save className="mr-1 inline h-3.5 w-3.5" />Simpan jadwal</button>
              {assignmentMap.has(`${editor.userId}|${editor.workDate}`) && (
                <button type="button" disabled={saving} onClick={() => void removeAssignment()} className="rounded-xl border border-rose-200 px-3 py-2.5 text-xs font-bold text-rose-600 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /></button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
