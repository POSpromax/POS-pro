import { getSupabase } from '../lib/supabase';

export interface AttendancePoint {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  maxAccuracyMeters: number;
  isActive: boolean;
  updatedAt?: string;
}

async function request(method: 'GET' | 'POST', body: Record<string, unknown>) {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sesi telah berakhir');
  const query = method === 'GET' ? `?${new URLSearchParams(body as Record<string, string>).toString()}` : '';
  const response = await fetch(`/api/attendance-locations${query}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Operasi titik absen gagal');
  return payload;
}

export const loadAttendancePoints = (branchId: string): Promise<{ locations: AttendancePoint[]; staffLocations: Record<string, string[]> }> =>
  request('GET', { branchId });

export const saveAttendancePoint = (input: {
  branchId: string;
  locationId?: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  maxAccuracyMeters: number;
}) => request('POST', { action: 'SAVE', ...input });

export const setAttendancePointActive = (branchId: string, locationId: string, isActive: boolean) =>
  request('POST', { action: 'SET_ACTIVE', branchId, locationId, isActive });

export const deleteAttendancePoint = (branchId: string, locationId: string) =>
  request('POST', { action: 'DELETE', branchId, locationId });

export const setStaffAttendancePoints = (branchId: string, userId: string, locationIds: string[]) =>
  request('POST', { action: 'SET_STAFF', branchId, userId, locationIds });
