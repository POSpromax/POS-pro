import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveBranchActor } from './requestAuthorization';

/**
 * Kelola titik absen per cabang (migration 068) dari aplikasi.
 *
 * GET  ?branchId              → titik (aktif & nonaktif) + pemetaan karyawan.
 * POST action=SAVE            → buat/ubah titik (label, koordinat, radius, akurasi).
 * POST action=SET_ACTIVE      → aktifkan/nonaktifkan titik (riwayat sesi tetap utuh).
 * POST action=DELETE          → hapus titik yang belum pernah dipakai sesi absen.
 * POST action=SET_STAFF       → ganti daftar titik yang boleh dipakai satu karyawan
 *                               (kosong = boleh semua titik aktif cabang).
 *
 * Hanya manajemen (owner/manajer/admin) cabang tersebut.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MANAGEMENT_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']);

interface Result { status: number; data: unknown }
const fail = (status: number, error: string): Result => ({ status, data: { error } });

interface LocationPayload {
  branchId?: string;
  action?: 'SAVE' | 'SET_ACTIVE' | 'DELETE' | 'SET_STAFF';
  locationId?: string;
  label?: string;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  maxAccuracyMeters?: number;
  isActive?: boolean;
  userId?: string;
  locationIds?: string[];
}

const toLocation = (row: any) => ({
  id: row.id,
  label: row.label,
  latitude: Number(row.latitude),
  longitude: Number(row.longitude),
  radiusMeters: Number(row.radius_meters),
  maxAccuracyMeters: Number(row.max_accuracy_meters),
  isActive: Boolean(row.is_active),
  updatedAt: row.updated_at,
});

export async function handleAttendanceLocationRequest(
  method: string,
  payload: LocationPayload,
  accessToken: string,
  admin: SupabaseClient,
): Promise<Result> {
  if (method !== 'GET' && method !== 'POST') return fail(405, 'Method not allowed');
  if (!accessToken) return fail(401, 'Sesi telah berakhir');
  if (!payload.branchId || !UUID_PATTERN.test(payload.branchId)) return fail(400, 'Outlet tidak valid');
  const actor = await resolveBranchActor(admin, accessToken, payload.branchId, method === 'GET' ? 15_000 : 0);
  if (!actor) return fail(401, 'Sesi telah berakhir');
  if (!MANAGEMENT_ROLES.has(actor.role)) return fail(403, 'Hanya manajemen yang dapat mengatur titik absen');
  const branchId = payload.branchId;

  if (method === 'GET') {
    const [locations, mapping] = await Promise.all([
      admin.from('attendance_locations')
        .select('id,label,latitude,longitude,radius_meters,max_accuracy_meters,is_active,updated_at')
        .eq('branch_id', branchId)
        .order('is_active', { ascending: false })
        .order('label', { ascending: true }),
      admin.from('staff_attendance_locations').select('user_id,location_id').eq('branch_id', branchId),
    ]);
    if (locations.error) {
      if (locations.error.code === '42P01') return fail(409, 'Terapkan migrasi 068 (titik absen) terlebih dahulu');
      return fail(500, 'Titik absen tidak dapat dimuat');
    }
    const staffLocations: Record<string, string[]> = {};
    for (const row of (mapping.data || []) as Array<{ user_id: string; location_id: string }>) {
      (staffLocations[row.user_id] ||= []).push(row.location_id);
    }
    return { status: 200, data: { locations: (locations.data || []).map(toLocation), staffLocations } };
  }

  if (payload.action === 'SAVE') {
    const label = String(payload.label || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    const latitude = Number(payload.latitude);
    const longitude = Number(payload.longitude);
    const radius = Math.round(Number(payload.radiusMeters ?? 50));
    const accuracy = Math.round(Number(payload.maxAccuracyMeters ?? 80));
    if (!label) return fail(400, 'Nama titik wajib diisi');
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return fail(400, 'Latitude tidak valid');
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return fail(400, 'Longitude tidak valid');
    if (latitude === 0 && longitude === 0) return fail(400, 'Koordinat belum diisi');
    if (!(radius >= 10 && radius <= 300)) return fail(400, 'Radius harus 10–300 meter');
    if (!(accuracy >= 5 && accuracy <= 200)) return fail(400, 'Batas akurasi GPS harus 5–200 meter');
    const row = {
      label,
      latitude: Number(latitude.toFixed(6)),
      longitude: Number(longitude.toFixed(6)),
      radius_meters: radius,
      max_accuracy_meters: accuracy,
      updated_at: new Date().toISOString(),
    };
    const query = payload.locationId
      ? (UUID_PATTERN.test(payload.locationId)
        ? admin.from('attendance_locations').update(row).eq('id', payload.locationId).eq('branch_id', branchId)
        : null)
      : admin.from('attendance_locations').insert({ ...row, tenant_id: actor.tenantId, branch_id: branchId, created_by: actor.userId, is_active: true });
    if (!query) return fail(400, 'Titik tidak valid');
    const { data, error } = await query.select('id,label,latitude,longitude,radius_meters,max_accuracy_meters,is_active,updated_at').maybeSingle();
    if (error) {
      if (String(error.code) === '23505') return fail(409, 'Nama titik sudah dipakai di cabang ini');
      return fail(500, 'Titik absen tidak dapat disimpan');
    }
    if (!data) return fail(404, 'Titik tidak ditemukan');
    return { status: payload.locationId ? 200 : 201, data: { location: toLocation(data) } };
  }

  if (payload.action === 'SET_ACTIVE') {
    if (!payload.locationId || !UUID_PATTERN.test(payload.locationId)) return fail(400, 'Titik tidak valid');
    const { data, error } = await admin.from('attendance_locations')
      .update({ is_active: Boolean(payload.isActive), updated_at: new Date().toISOString() })
      .eq('id', payload.locationId).eq('branch_id', branchId)
      .select('id,label,latitude,longitude,radius_meters,max_accuracy_meters,is_active,updated_at').maybeSingle();
    if (error || !data) return fail(404, 'Titik tidak ditemukan');
    return { status: 200, data: { location: toLocation(data) } };
  }

  if (payload.action === 'DELETE') {
    if (!payload.locationId || !UUID_PATTERN.test(payload.locationId)) return fail(400, 'Titik tidak valid');
    const { count } = await admin.from('attendance_sessions')
      .select('id', { count: 'exact', head: true })
      .or(`location_in.eq.${payload.locationId},location_out.eq.${payload.locationId}`);
    if ((count || 0) > 0) return fail(409, 'Titik sudah dipakai absen; nonaktifkan saja agar riwayat tetap utuh');
    const { error } = await admin.from('attendance_locations').delete().eq('id', payload.locationId).eq('branch_id', branchId);
    if (error) return fail(500, 'Titik absen tidak dapat dihapus');
    return { status: 200, data: { ok: true } };
  }

  if (payload.action === 'SET_STAFF') {
    if (!payload.userId || !UUID_PATTERN.test(payload.userId)) return fail(400, 'Karyawan tidak valid');
    const ids = [...new Set((payload.locationIds || []).map(String))].filter((id) => UUID_PATTERN.test(id)).slice(0, 20);
    const { data: member } = await admin.from('branch_members').select('user_id').eq('branch_id', branchId).eq('user_id', payload.userId).maybeSingle();
    if (!member) return fail(404, 'Karyawan bukan anggota cabang ini');
    if (ids.length) {
      const { data: valid } = await admin.from('attendance_locations').select('id').eq('branch_id', branchId).in('id', ids);
      if ((valid || []).length !== ids.length) return fail(400, 'Ada titik yang bukan milik cabang ini');
    }
    const { error: deleteError } = await admin.from('staff_attendance_locations').delete().eq('branch_id', branchId).eq('user_id', payload.userId);
    if (deleteError) return fail(500, 'Penugasan titik tidak dapat disimpan');
    if (ids.length) {
      const { error } = await admin.from('staff_attendance_locations').insert(ids.map((locationId) => ({
        tenant_id: actor.tenantId,
        branch_id: branchId,
        user_id: payload.userId,
        location_id: locationId,
      })));
      if (error) return fail(500, 'Penugasan titik tidak dapat disimpan');
    }
    return { status: 200, data: { userId: payload.userId, locationIds: ids } };
  }

  return fail(400, 'Aksi titik absen tidak dikenal');
}
