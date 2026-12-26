import type { AttendanceRecord } from '../types/pos';
import { getSupabase } from '../lib/supabase';

export class AttendanceSessionError extends Error {
  constructor(message = 'Sesi absensi telah berakhir. Masukkan PIN kembali.') {
    super(message);
    this.name = 'AttendanceSessionError';
  }
}

/** Server menolak karena status absen berubah (mis. sudah absen dari HP lain). */
export class AttendanceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttendanceConflictError';
  }
}

/** Tanpa batas waktu, sinyal lemah membuat tombol absen berputar selamanya. */
async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch {
    throw new Error('Koneksi ke server terputus atau terlalu lambat. Periksa internet lalu coba lagi.');
  } finally {
    clearTimeout(timer);
  }
}

async function getAccessToken() {
  const supabase = getSupabase();
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token) return data.session.access_token;

  // PIN cloud membuat sesi Auth penuh. Jika access token kedaluwarsa tetapi
  // refresh token masih ada, pulihkan satu kali sebelum memaksa login ulang.
  const { data: refreshed, error } = await supabase.auth.refreshSession();
  if (!error && refreshed.session?.access_token) return refreshed.session.access_token;
  // Refresh gagal karena jaringan bukan berarti sesi berakhir; jangan logout.
  if (error?.name === 'AuthRetryableFetchError') {
    throw new Error('Koneksi ke server terputus. Periksa internet lalu coba lagi.');
  }
  throw new AttendanceSessionError();
}

/**
 * Riwayat presensi. Bawaan: GABUNGAN semua cabang (absensi dipantau satu,
 * di mana pun karyawan absen). branchId hanya konteks otorisasi.
 */
export async function listCloudAttendance(
  branchId: string,
  userId?: string,
  scope: 'ALL' | 'BRANCH' = 'ALL',
  range?: { from?: string; to?: string },
): Promise<AttendanceRecord[]> {
  const token = await getAccessToken();
  const params = new URLSearchParams({ branchId });
  if (scope === 'ALL') params.set('scope', 'ALL');
  if (userId) params.set('userId', userId);
  if (range?.from) params.set('from', range.from);
  if (range?.to) params.set('to', range.to);
  const response = await fetchWithTimeout(`/api/attendance?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) throw new AttendanceSessionError();
  if (!response.ok) throw new Error(payload.error || 'Riwayat presensi gagal dimuat');
  return payload.records || [];
}

export async function saveCloudAttendance(record: AttendanceRecord): Promise<AttendanceRecord> {
  const token = await getAccessToken();
  const response = await fetchWithTimeout('/api/attendance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      branchId: record.branchId,
      type: record.type,
      latitude: record.latitude,
      longitude: record.longitude,
      accuracyMeters: record.accuracyMeters,
      selfiePublicId: record.photoPublicId,
      verificationMethod: record.verificationMethod,
      requestId: record.requestId,
      locationId: record.locationId,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) throw new AttendanceSessionError();
  if (response.status === 409) throw new AttendanceConflictError(payload.error || 'Status absensi sudah berubah');
  if (!response.ok) throw new Error(payload.error || 'Absensi gagal disimpan');
  return { ...record, ...payload };
}

export interface AttendanceLocationOption {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  maxAccuracyMeters: number;
}

export interface AttendanceOpenSession {
  id: string;
  clock_in_at: string;
  branch_in: string | null;
  branchName?: string | null;
  location_in?: string | null;
  /** > 14 jam dan sudah ganti hari: kemungkinan lupa clock-out kemarin. */
  overdue?: boolean;
}

export interface AttendanceDayPlan {
  id: string;
  branchId: string;
  branchName: string | null;
  label: string | null;
  startsAt: string;
  endsAt: string;
  status: string;
}

export interface AttendanceDaySession {
  id: string;
  clockInAt: string;
  clockOutAt: string | null;
  branchIn: string | null;
  branchInName: string | null;
  branchOut: string | null;
  branchOutName: string | null;
  status: string;
  minutesLate: number;
}

export interface AttendanceScheduleRules {
  minGapMinutes: number;
  maxSessionsPerDay: number;
  maxHoursPerDay: number;
  crossBranchEnabled?: boolean;
}

export interface AttendanceContext {
  workDate: string;
  locations: AttendanceLocationOption[];
  /** Titik aktif di SEMUA cabang tempat karyawan menjadi anggota (karyawan rolling). */
  memberLocations?: Array<AttendanceLocationOption & { branchId: string; branchName: string }>;
  locationsReady: boolean;
  /** false/undefined = server lama atau migrasi 068 belum ada. */
  sessionsReady?: boolean;
  openSession: AttendanceOpenSession | null;
  /** Sesi kemarin yang tidak pernah ditutup; tidak menghalangi clock-in baru. */
  staleSession?: AttendanceOpenSession | null;
  assignment: {
    id: string;
    label: string | null;
    starts_at: string;
    ends_at: string;
    status: string;
    branch_id: string;
  } | null;
  branchName: string;
  /** Jadwal hari ini di SEMUA cabang (karyawan bisa 3 lokasi). */
  dayPlans?: AttendanceDayPlan[];
  /** Sesi absensi hari ini lintas cabang. */
  todaySessions?: AttendanceDaySession[];
  todayMinutes?: number;
  scheduleRules?: AttendanceScheduleRules | null;
}

/**
 * Konteks absensi: titik absen cabang + sesi yang masih terbuka (bisa dari
 * cabang lain) + jadwal hari ini. Dipakai untuk memilih titik dan menentukan
 * aksi berikutnya (CLOCK_IN / CLOCK_OUT lintas cabang).
 */
export async function fetchAttendanceContext(branchId: string): Promise<AttendanceContext> {
  const token = await getAccessToken();
  const params = new URLSearchParams({ branchId, context: '1' });
  const response = await fetchWithTimeout(`/api/attendance?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) throw new AttendanceSessionError();
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.context) throw new Error(payload.error || 'Status absensi gagal dimuat');
  return payload.context as AttendanceContext;
}
