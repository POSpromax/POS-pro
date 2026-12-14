import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Crosshair, Loader2, MapPin, MapPinned, Pencil, Plus, Power, Trash2, UserRound, X } from 'lucide-react';
import type { UserAccount } from '../../types/pos';
import {
  type AttendancePoint,
  deleteAttendancePoint,
  loadAttendancePoints,
  saveAttendancePoint,
  setAttendancePointActive,
  setStaffAttendancePoints,
} from '../../services/attendanceLocationService';

interface Props {
  branchId: string;
  branchName: string;
  staffAccounts: UserAccount[];
  onShowToast: (title: string, message: string) => void;
}

interface Draft {
  id?: string;
  label: string;
  latitude: string;
  longitude: string;
  radiusMeters: number;
  maxAccuracyMeters: number;
}

const EMPTY_DRAFT: Draft = { label: '', latitude: '', longitude: '', radiusMeters: 50, maxAccuracyMeters: 80 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const mapsUrl = (point: Pick<AttendancePoint, 'latitude' | 'longitude'>) =>
  `https://www.google.com/maps?q=${point.latitude},${point.longitude}`;

/**
 * Kelola titik absen cabang langsung dari aplikasi (sebelumnya hanya lewat SQL).
 * Karyawan rolling boleh absen masuk di cabang A dan pulang di cabang B selama
 * berada dalam radius titik aktif cabang tempat ia menekan tombol.
 */
export const AttendanceLocationsPanel: React.FC<Props> = ({ branchId, branchName, staffAccounts, onShowToast }) => {
  const [points, setPoints] = useState<AttendancePoint[]>([]);
  const [staffLocations, setStaffLocations] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [gpsAccuracy, setGpsAccuracy] = useState<number | null>(null);
  const [staffEditor, setStaffEditor] = useState<UserAccount | null>(null);
  const [staffSelection, setStaffSelection] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await loadAttendancePoints(branchId);
      setPoints(result.locations);
      setStaffLocations(result.staffLocations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Titik absen gagal dimuat');
    } finally {
      setLoading(false);
    }
  }, [branchId]);

  useEffect(() => { void load(); }, [load]);

  const activePoints = useMemo(() => points.filter((point) => point.isActive), [points]);
  const staff = useMemo(
    () => staffAccounts.filter((account) => UUID.test(account.id) && account.isActive !== false && (!account.branchIds?.length || account.branchIds.includes(branchId))),
    [staffAccounts, branchId],
  );

  const useCurrentLocation = () => {
    if (!navigator.geolocation) { onShowToast('GPS tidak tersedia', 'Perangkat ini tidak mendukung lokasi.'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        setGpsAccuracy(Math.round(position.coords.accuracy));
        setDraft((current) => ({
          ...(current || EMPTY_DRAFT),
          latitude: position.coords.latitude.toFixed(6),
          longitude: position.coords.longitude.toFixed(6),
        }));
      },
      (err) => {
        setLocating(false);
        onShowToast('Lokasi gagal dibaca', err.code === 1 ? 'Izinkan akses lokasi untuk aplikasi ini.' : 'Coba lagi di area terbuka.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  };

  const submitDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await saveAttendancePoint({
        branchId,
        locationId: draft.id,
        label: draft.label,
        latitude: Number(draft.latitude),
        longitude: Number(draft.longitude),
        radiusMeters: draft.radiusMeters,
        maxAccuracyMeters: draft.maxAccuracyMeters,
      });
      onShowToast('Titik absen disimpan', `${draft.label} · radius ${draft.radiusMeters} m`);
      setDraft(null);
      setGpsAccuracy(null);
      await load();
    } catch (err) {
      onShowToast('Gagal menyimpan', err instanceof Error ? err.message : 'Coba lagi');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (point: AttendancePoint) => {
    try {
      await setAttendancePointActive(branchId, point.id, !point.isActive);
      setPoints((current) => current.map((row) => (row.id === point.id ? { ...row, isActive: !point.isActive } : row)));
    } catch (err) {
      onShowToast('Gagal mengubah status', err instanceof Error ? err.message : 'Coba lagi');
    }
  };

  const removePoint = async (point: AttendancePoint) => {
    if (!window.confirm(`Hapus titik "${point.label}"? Titik yang sudah dipakai absen hanya bisa dinonaktifkan.`)) return;
    try {
      await deleteAttendancePoint(branchId, point.id);
      onShowToast('Titik dihapus', point.label);
      await load();
    } catch (err) {
      onShowToast('Tidak bisa dihapus', err instanceof Error ? err.message : 'Coba lagi');
    }
  };

  const openStaffEditor = (account: UserAccount) => {
    setStaffEditor(account);
    setStaffSelection(staffLocations[account.id] || []);
  };

  const saveStaffSelection = async () => {
    if (!staffEditor) return;
    setSaving(true);
    try {
      await setStaffAttendancePoints(branchId, staffEditor.id, staffSelection);
      setStaffLocations((current) => ({ ...current, [staffEditor.id]: staffSelection }));
      onShowToast('Titik karyawan diperbarui', staffEditor.name);
      setStaffEditor(null);
    } catch (err) {
      onShowToast('Gagal menyimpan', err instanceof Error ? err.message : 'Coba lagi');
    } finally {
      setSaving(false);
    }
  };

  const draftValid = Boolean(draft && draft.label.trim() && Number.isFinite(Number(draft.latitude)) && Number.isFinite(Number(draft.longitude)) && draft.latitude !== '' && draft.longitude !== '');

  return (
    <section className="mt-5 rounded-[1.5rem] border border-[var(--panel-border)] bg-[var(--surface-card)] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold text-slate-400">Titik absen · {branchName}</p>
          <h3 className="mt-0.5 text-[16px] font-extrabold text-[var(--text-primary)]">Lokasi absen masuk & pulang</h3>
          <p className="mt-1 max-w-xl text-[12.5px] leading-relaxed text-slate-500">Karyawan rolling bisa masuk di satu cabang dan pulang di cabang lain, asal berada dalam radius titik aktif cabang tempat ia absen.</p>
        </div>
        <button type="button" onClick={() => { setDraft({ ...EMPTY_DRAFT }); setGpsAccuracy(null); }}
          className="flex min-h-11 items-center gap-2 rounded-2xl bg-[var(--primary)] px-4 text-[13px] font-bold text-white shadow-sm active:scale-[.98]">
          <Plus className="h-4 w-4" /> Tambah titik
        </button>
      </div>

      {error && <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[12.5px] font-semibold text-amber-800">{error}</div>}

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {loading && points.length === 0 && <div className="flex items-center gap-2 p-4 text-[13px] text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Memuat titik…</div>}
        {!loading && points.length === 0 && !error && (
          <div className="rounded-2xl border border-dashed border-slate-300 p-5 text-center sm:col-span-2">
            <MapPinned className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2 text-[14px] font-bold text-slate-700">Belum ada titik absen</p>
            <p className="mt-1 text-[12.5px] text-slate-500">Berdiri di outlet, ketuk “Tambah titik”, lalu “Pakai lokasi saya”.</p>
          </div>
        )}
        {points.map((point) => (
          <article key={point.id} className={`rounded-2xl border p-4 transition ${point.isActive ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-70'}`}>
            <div className="flex items-start gap-3">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${point.isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-200 text-slate-500'}`}><MapPin className="h-5 w-5" /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14px] font-bold text-slate-900">{point.label}</p>
                <p className="mt-0.5 text-[12px] text-slate-500">Radius {point.radiusMeters} m · akurasi ≤ {point.maxAccuracyMeters} m</p>
                <a href={mapsUrl(point)} target="_blank" rel="noreferrer" className="mt-0.5 inline-block text-[12px] font-semibold text-[var(--primary-hover,#047857)] underline-offset-2 hover:underline">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</a>
              </div>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${point.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{point.isActive ? 'Aktif' : 'Nonaktif'}</span>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => setDraft({ id: point.id, label: point.label, latitude: String(point.latitude), longitude: String(point.longitude), radiusMeters: point.radiusMeters, maxAccuracyMeters: point.maxAccuracyMeters })}
                className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-100 text-[12.5px] font-bold text-slate-700 active:scale-[.98]"><Pencil className="h-3.5 w-3.5" /> Ubah</button>
              <button type="button" onClick={() => void toggleActive(point)}
                className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-100 text-[12.5px] font-bold text-slate-700 active:scale-[.98]"><Power className="h-3.5 w-3.5" /> {point.isActive ? 'Nonaktifkan' : 'Aktifkan'}</button>
              <button type="button" onClick={() => void removePoint(point)} aria-label={`Hapus ${point.label}`}
                className="flex min-h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600 active:scale-[.98]"><Trash2 className="h-4 w-4" /></button>
            </div>
          </article>
        ))}
      </div>

      {activePoints.length > 1 && staff.length > 0 && (
        <div className="mt-5">
          <p className="text-[13px] font-bold text-slate-800">Titik per karyawan</p>
          <p className="text-[12px] text-slate-500">Kosong = boleh semua titik aktif cabang ini.</p>
          <div className="mt-2 divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {staff.map((account) => {
              const assigned = (staffLocations[account.id] || []).map((id) => points.find((point) => point.id === id)?.label).filter(Boolean);
              return (
                <button key={account.id} type="button" onClick={() => openStaffEditor(account)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left active:bg-slate-50">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500"><UserRound className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13.5px] font-bold text-slate-800">{account.name}</span>
                    <span className="block truncate text-[12px] text-slate-500">{assigned.length ? assigned.join(', ') : 'Semua titik'}</span>
                  </span>
                  <Pencil className="h-3.5 w-3.5 text-slate-400" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {draft && (
        <div className="fixed inset-0 z-[140] flex items-end justify-center sm:items-center sm:p-4">
          <button type="button" aria-label="Tutup" onClick={() => setDraft(null)} className="hr-scrim absolute inset-0 bg-slate-950/45" />
          <div className="hr-sheet relative max-h-[calc(100%-2rem)] w-full overflow-y-auto rounded-t-[1.5rem] bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:max-w-md sm:rounded-[1.5rem]">
            <div className="flex items-center justify-between">
              <h4 className="text-[16px] font-extrabold text-slate-900">{draft.id ? 'Ubah titik absen' : 'Titik absen baru'}</h4>
              <button type="button" onClick={() => setDraft(null)} aria-label="Tutup" className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <label className="mt-4 block text-[12px] font-bold text-slate-600">Nama titik
              <input value={draft.label} maxLength={40} onChange={(event) => setDraft({ ...draft, label: event.target.value })} placeholder="Mis. Pintu depan, Dapur"
                className="mt-1 h-12 w-full rounded-xl border border-slate-200 px-3 text-[14px] font-semibold outline-none focus:border-[var(--primary)]" />
            </label>
            <button type="button" onClick={useCurrentLocation} disabled={locating}
              className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--primary)] text-[13.5px] font-bold text-[var(--primary-hover,#047857)] disabled:opacity-60">
              {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Crosshair className="h-4 w-4" />} {locating ? 'Membaca GPS…' : 'Pakai lokasi saya sekarang'}
            </button>
            {gpsAccuracy !== null && (
              <p className={`mt-1.5 text-[12px] font-semibold ${gpsAccuracy > draft.maxAccuracyMeters ? 'text-amber-700' : 'text-emerald-700'}`}>
                Akurasi GPS ± {gpsAccuracy} m{gpsAccuracy > draft.maxAccuracyMeters ? ' — kurang akurat, coba dekat jendela/area terbuka.' : ''}
              </p>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block text-[12px] font-bold text-slate-600">Latitude
                <input inputMode="decimal" value={draft.latitude} onChange={(event) => setDraft({ ...draft, latitude: event.target.value.replace(',', '.') })}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-[13px] tabular-nums outline-none focus:border-[var(--primary)]" />
              </label>
              <label className="block text-[12px] font-bold text-slate-600">Longitude
                <input inputMode="decimal" value={draft.longitude} onChange={(event) => setDraft({ ...draft, longitude: event.target.value.replace(',', '.') })}
                  className="mt-1 h-11 w-full rounded-xl border border-slate-200 px-3 text-[13px] tabular-nums outline-none focus:border-[var(--primary)]" />
              </label>
            </div>
            <label className="mt-4 block text-[12px] font-bold text-slate-600">
              <span className="flex justify-between"><span>Radius absen</span><span className="text-slate-900">{draft.radiusMeters} m</span></span>
              <input type="range" min={10} max={300} step={5} value={draft.radiusMeters} onChange={(event) => setDraft({ ...draft, radiusMeters: Number(event.target.value) })} className="mt-2 w-full accent-[var(--primary)]" />
            </label>
            <label className="mt-3 block text-[12px] font-bold text-slate-600">
              <span className="flex justify-between"><span>Batas akurasi GPS</span><span className="text-slate-900">{draft.maxAccuracyMeters} m</span></span>
              <input type="range" min={5} max={200} step={5} value={draft.maxAccuracyMeters} onChange={(event) => setDraft({ ...draft, maxAccuracyMeters: Number(event.target.value) })} className="mt-2 w-full accent-[var(--primary)]" />
            </label>
            <button type="button" disabled={!draftValid || saving} onClick={() => void submitDraft()}
              className="mt-5 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--primary)] text-[14px] font-extrabold text-white disabled:opacity-50 active:scale-[.99]">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Simpan titik
            </button>
          </div>
        </div>
      )}

      {staffEditor && (
        <div className="fixed inset-0 z-[140] flex items-end justify-center sm:items-center sm:p-4">
          <button type="button" aria-label="Tutup" onClick={() => setStaffEditor(null)} className="hr-scrim absolute inset-0 bg-slate-950/45" />
          <div className="hr-sheet relative w-full rounded-t-[1.5rem] bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:max-w-md sm:rounded-[1.5rem]">
            <h4 className="text-[16px] font-extrabold text-slate-900">Titik untuk {staffEditor.name}</h4>
            <p className="mt-0.5 text-[12.5px] text-slate-500">Tidak memilih apa pun = boleh semua titik aktif.</p>
            <div className="mt-3 space-y-2">
              {activePoints.map((point) => {
                const checked = staffSelection.includes(point.id);
                return (
                  <label key={point.id} className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3 ${checked ? 'border-[var(--primary)] bg-emerald-50/60' : 'border-slate-200'}`}>
                    <input type="checkbox" checked={checked} onChange={() => setStaffSelection((current) => (checked ? current.filter((id) => id !== point.id) : [...current, point.id]))} className="h-4 w-4 accent-[var(--primary)]" />
                    <span className="text-[13.5px] font-bold text-slate-800">{point.label}</span>
                    <span className="ml-auto text-[12px] text-slate-500">{point.radiusMeters} m</span>
                  </label>
                );
              })}
            </div>
            <div className="mt-5 flex gap-2">
              <button type="button" onClick={() => setStaffEditor(null)} className="min-h-12 flex-1 rounded-2xl bg-slate-100 text-[14px] font-bold text-slate-700">Batal</button>
              <button type="button" disabled={saving} onClick={() => void saveStaffSelection()} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[var(--primary)] text-[14px] font-extrabold text-white disabled:opacity-50">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />} Simpan
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
