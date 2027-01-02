import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveTenantActor } from './requestAuthorization';

/**
 * Kotak notifikasi HR (migration 073).
 *
 * Pengajuan karyawan (izin, kasbon, tukar shift) → satu baris per penyetuju
 * (owner/manajer cabang + owner tenant). Keputusan → satu baris untuk pemohon.
 * Klien menerima INSERT lewat realtime (RLS: hanya baris miliknya).
 *
 * Kegagalan menulis notifikasi TIDAK boleh menggagalkan pengajuan: semua fungsi
 * di sini menelan error dan hanya mencatat ke log.
 */

export type HrNotificationKind =
  | 'LEAVE_REQUEST'
  | 'KASBON_REQUEST'
  | 'SWAP_REQUEST'
  | 'LEAVE_REVIEWED'
  | 'KASBON_REVIEWED'
  | 'SWAP_REVIEWED'
  | 'DISCIPLINE_WARNING'
  | 'PENALTY_NOTICE'
  | 'PERFORMANCE_REVIEW';

interface NotifyBase {
  tenantId: string;
  branchId: string;
  actorUserId: string;
  kind: HrNotificationKind;
  title: string;
  body: string;
  refTable: string;
  refId: string;
}

const APPROVER_ROLES = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Penyetuju: owner & manajemen di SEMUA cabang tenant. Izin/kasbon dipantau
 * satu lintas cabang, jadi pengajuan dari cabang mana pun sampai ke semuanya.
 */
export async function resolveApproverIds(
  admin: SupabaseClient,
  tenantId: string,
  branchId: string,
  excludeUserId?: string,
): Promise<string[]> {
  const { data: tenantBranches } = await admin.from('branches').select('id').eq('tenant_id', tenantId);
  const branchIds = (tenantBranches || []).map((row: { id: string }) => row.id);
  if (!branchIds.length) return [];
  const { data: members } = await admin
    .from('branch_members')
    .select('user_id,branch_id,role')
    .in('branch_id', branchIds)
    .in('role', APPROVER_ROLES)
    .eq('is_active', true);
  const ids = new Set<string>();
  for (const row of (members || []) as Array<{ user_id: string; branch_id: string; role: string }>) {
    if (row.user_id === excludeUserId) continue;
    ids.add(row.user_id);
  }
  return [...ids];
}

async function insertRows(admin: SupabaseClient, base: NotifyBase, recipients: string[]) {
  if (!recipients.length) return 0;
  const { error } = await admin.from('hr_notifications').insert(recipients.map((recipient) => ({
    tenant_id: base.tenantId,
    branch_id: base.branchId,
    recipient_user_id: recipient,
    actor_user_id: base.actorUserId,
    kind: base.kind,
    title: base.title.slice(0, 120),
    body: base.body.slice(0, 400),
    ref_table: base.refTable,
    ref_id: base.refId,
  })));
  if (error) {
    // 42P01 = migration 073 belum diterapkan; pengajuan tetap berhasil.
    if (error.code !== '42P01') console.warn('[hr-notify] gagal menulis notifikasi', error.code, error.message);
    return 0;
  }
  return recipients.length;
}

export async function notifyApprovers(admin: SupabaseClient, base: NotifyBase): Promise<number> {
  try {
    const recipients = await resolveApproverIds(admin, base.tenantId, base.branchId, base.actorUserId);
    return await insertRows(admin, base, recipients);
  } catch (error) {
    console.warn('[hr-notify] notifyApprovers', error);
    return 0;
  }
}

export async function notifyUser(admin: SupabaseClient, base: NotifyBase, recipientUserId: string): Promise<number> {
  try {
    if (!recipientUserId || recipientUserId === base.actorUserId) return 0;
    return await insertRows(admin, base, [recipientUserId]);
  } catch (error) {
    console.warn('[hr-notify] notifyUser', error);
    return 0;
  }
}

const LEAVE_LABEL: Record<string, string> = {
  SICK: 'Izin sakit',
  PERMIT: 'Izin pribadi',
  ANNUAL: 'Cuti',
  UNPAID: 'Izin tanpa dibayar',
  OTHER: 'Izin',
};
export const leaveLabel = (code?: string | null) => LEAVE_LABEL[String(code || '')] || 'Izin';

const dateId = (value?: string | null) => {
  if (!value) return '';
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return value;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};
export const dateRangeId = (start?: string | null, end?: string | null) =>
  !end || end === start ? dateId(start) : `${dateId(start)} – ${dateId(end)}`;
export const rupiah = (value: number) => `Rp ${Math.round(value).toLocaleString('id-ID')}`;

// ---------------------------------------------------------------------------
// API kotak masuk: GET daftar + jumlah belum dibaca, PATCH tandai dibaca.
// ---------------------------------------------------------------------------

interface InboxResult { status: number; data: unknown }

export async function handleHrNotificationRequest(
  method: string,
  payload: Record<string, unknown>,
  accessToken: string,
  admin: SupabaseClient,
): Promise<InboxResult> {
  if (!accessToken) return { status: 401, data: { error: 'Sesi telah berakhir' } };
  const actor = await resolveTenantActor(admin, accessToken, method === 'GET' ? 15_000 : 0);
  if (!actor) return { status: 401, data: { error: 'Sesi telah berakhir' } };

  if (method === 'GET') {
    const limit = Math.min(100, Math.max(1, Number(payload.limit) || 40));
    const [list, unread] = await Promise.all([
      admin.from('hr_notifications')
        .select('id,branch_id,kind,title,body,ref_table,ref_id,created_at,read_at')
        .eq('recipient_user_id', actor.userId)
        .order('created_at', { ascending: false })
        .limit(limit),
      admin.from('hr_notifications')
        .select('id', { count: 'exact', head: true })
        .eq('recipient_user_id', actor.userId)
        .is('read_at', null),
    ]);
    if (list.error) {
      if (list.error.code === '42P01') return { status: 200, data: { items: [], unread: 0, ready: false } };
      return { status: 500, data: { error: 'Notifikasi tidak dapat dimuat' } };
    }
    return { status: 200, data: { items: list.data || [], unread: unread.count || 0, ready: true } };
  }

  if (method === 'PATCH' || method === 'POST') {
    const ids = Array.isArray(payload.ids) ? (payload.ids as unknown[]).map(String).filter((id) => UUID_PATTERN.test(id)).slice(0, 200) : [];
    let query = admin.from('hr_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('recipient_user_id', actor.userId)
      .is('read_at', null);
    if (!payload.all) {
      if (!ids.length) return { status: 400, data: { error: 'Notifikasi tidak valid' } };
      query = query.in('id', ids);
    }
    const { error } = await query;
    if (error) return { status: 500, data: { error: 'Notifikasi tidak dapat ditandai' } };
    return { status: 200, data: { ok: true } };
  }

  return { status: 405, data: { error: 'Method not allowed' } };
}

// ---------------------------------------------------------------------------
// Token perangkat (migration 077): penerima notifikasi native di APK.
// POST   + Bearer sesi        → daftarkan perangkat, balas token sekali.
// GET    + X-Device-Token     → notifikasi belum dibaca setelah `after`.
// DELETE + X-Device-Token     → cabut token (logout / ganti akun).
// ---------------------------------------------------------------------------

const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const DEVICE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

export async function hashDeviceToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function newDeviceToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function handleHrNotificationDeviceRequest(
  method: string,
  payload: Record<string, unknown>,
  credentials: { accessToken: string; deviceToken: string },
  admin: SupabaseClient,
): Promise<InboxResult> {
  if (method === 'POST') {
    if (!credentials.accessToken) return { status: 401, data: { error: 'Sesi telah berakhir' } };
    const actor = await resolveTenantActor(admin, credentials.accessToken, 0);
    if (!actor) return { status: 401, data: { error: 'Sesi telah berakhir' } };
    const deviceId = String(payload.deviceId || '');
    if (!DEVICE_ID_PATTERN.test(deviceId)) return { status: 400, data: { error: 'Perangkat tidak valid' } };
    const now = new Date().toISOString();
    // Satu perangkat = satu penerima aktif: token lama di perangkat ini dicabut.
    await admin.from('hr_notification_devices').update({ revoked_at: now }).eq('device_id', deviceId).is('revoked_at', null);
    const token = newDeviceToken();
    const { error } = await admin.from('hr_notification_devices').insert({
      tenant_id: actor.tenantId,
      user_id: actor.userId,
      device_id: deviceId,
      token_hash: await hashDeviceToken(token),
      platform: 'android',
      last_seen_at: now,
    });
    if (error) {
      if (error.code === '42P01') return { status: 503, data: { error: 'Notifikasi perangkat belum diaktifkan' } };
      return { status: 500, data: { error: 'Perangkat tidak dapat didaftarkan' } };
    }
    return { status: 200, data: { token } };
  }

  if (!DEVICE_TOKEN_PATTERN.test(credentials.deviceToken)) return { status: 401, data: { error: 'Token perangkat tidak valid' } };
  const tokenHash = await hashDeviceToken(credentials.deviceToken);
  const { data: device, error: deviceError } = await admin.from('hr_notification_devices')
    .select('id,user_id,last_seen_at')
    .eq('token_hash', tokenHash)
    .is('revoked_at', null)
    .maybeSingle();
  if (deviceError) return { status: 500, data: { error: 'Perangkat tidak dapat diperiksa' } };
  if (!device) return { status: 401, data: { error: 'Token perangkat tidak berlaku' } };

  if (method === 'DELETE') {
    await admin.from('hr_notification_devices').update({ revoked_at: new Date().toISOString() }).eq('id', device.id);
    return { status: 200, data: { ok: true } };
  }

  if (method !== 'GET') return { status: 405, data: { error: 'Method not allowed' } };

  // Akun yang dinonaktifkan berhenti menerima notifikasi di perangkatnya.
  const { data: profile } = await admin.from('user_profiles').select('is_active').eq('user_id', device.user_id).maybeSingle();
  if (!profile?.is_active) {
    await admin.from('hr_notification_devices').update({ revoked_at: new Date().toISOString() }).eq('id', device.id);
    return { status: 401, data: { error: 'Akun tidak aktif' } };
  }

  const now = Date.now();
  if (!device.last_seen_at || now - new Date(device.last_seen_at).getTime() > 10 * 60_000) {
    await admin.from('hr_notification_devices').update({ last_seen_at: new Date(now).toISOString() }).eq('id', device.id);
  }

  // Kursor = created_at baris terakhir yang sudah tampil, dipakai APA ADANYA
  // (presisi mikrodetik Postgres; dibulatkan ke milidetik akan memunculkan
  // baris yang sama berulang). Tanpa kursor: 15 menit terakhir saja.
  const rawAfter = String(payload.after || '');
  const afterMs = ISO_TIMESTAMP_PATTERN.test(rawAfter) ? Date.parse(rawAfter) : NaN;
  const after = Number.isFinite(afterMs) && afterMs > now - 7 * 86_400_000
    ? rawAfter
    : new Date(now - (Number.isFinite(afterMs) ? 7 * 86_400_000 : 15 * 60_000)).toISOString();
  const { data: rows, error } = await admin.from('hr_notifications')
    .select('id,kind,title,body,created_at')
    .eq('recipient_user_id', device.user_id)
    .is('read_at', null)
    .gt('created_at', after)
    .order('created_at', { ascending: true })
    .limit(10);
  if (error) return { status: 500, data: { error: 'Notifikasi tidak dapat dimuat' } };
  return { status: 200, data: { items: rows || [] } };
}
