import type { AttendanceRecord } from '../types/pos';
import { getSupabase } from '../lib/supabase';

export class AttendanceSessionError extends Error {
  constructor(message = 'Sesi absensi telah berakhir. Masukkan PIN kembali.') {
    super(message);
    this.name = 'AttendanceSessionError';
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
  throw new AttendanceSessionError();
}

export async function listCloudAttendance(branchId: string, userId?: string): Promise<AttendanceRecord[]> {
  const token = await getAccessToken();
  const params = new URLSearchParams({ branchId });
  if (userId) params.set('userId', userId);
  const response = await fetch(`/api/attendance?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) throw new AttendanceSessionError();
  if (!response.ok) throw new Error(payload.error || 'Riwayat presensi gagal dimuat');
  return payload.records || [];
}

export async function saveCloudAttendance(record: AttendanceRecord): Promise<AttendanceRecord> {
  const token = await getAccessToken();
  const response = await fetch('/api/attendance', {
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
}

export interface AttendanceContext {
  workDate: string;
  locations: AttendanceLocationOption[];
  locationsReady: boolean;
  openSession: AttendanceOpenSession | null;
  assignment: {
    id: string;
    label: string | null;
    starts_at: string;
    ends_at: string;
    status: string;
    branch_id: string;
  } | null;
  branchName: string;
}

/**
 * Konteks absensi: titik absen cabang + sesi yang masih terbuka (bisa dari
 * cabang lain) + jadwal hari ini. Dipakai untuk memilih titik dan menentukan
 * aksi berikutnya (CLOCK_IN / CLOCK_OUT lintas cabang).
 */
export async function fetchAttendanceContext(branchId: string): Promise<AttendanceContext | null> {
  const token = await getAccessToken();
  const params = new URLSearchParams({ branchId, context: '1' });
  const response = await fetch(`/api/attendance?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) throw new AttendanceSessionError();
  if (!response.ok) return null;
  const payload = await response.json().catch(() => ({}));
  return (payload.context || null) as AttendanceContext | null;
}
