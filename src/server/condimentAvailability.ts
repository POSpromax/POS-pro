import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBranchId } from '../utils/branchId';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MUTATE_ROLES = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'];

/**
 * Pintasan kasir: tandai satu topping habis/tersedia, atau semuanya tersedia lagi.
 *
 * Hanya menyentuh `condiment_options.is_available`. Simpan grup lewat Pengaturan
 * menulis ulang nama, harga, dan urutan seluruh opsi serta khusus admin ke atas.
 */
export async function handleCondimentAvailabilityRequest(
  payload: Record<string, unknown>,
  accessToken: string,
  admin: SupabaseClient,
) {
  const fail = (status: number, error: string) => ({ status, data: { error } });
  if (!accessToken) return fail(401, 'Tidak terautentikasi');
  const { data: { user } } = await admin.auth.getUser(accessToken);
  if (!user) return fail(401, 'Sesi tidak valid');

  const branchId = normalizeBranchId(String(payload.branchId || ''));
  if (!UUID_PATTERN.test(branchId)) return fail(400, 'ID outlet tidak valid. Muat ulang lalu coba kembali.');
  const restoreAll = payload.action === 'RESTORE_ALL';
  const optionId = String(payload.optionId || '');
  if (!restoreAll && (!UUID_PATTERN.test(optionId) || typeof payload.isAvailable !== 'boolean')) {
    return fail(400, 'Topping atau statusnya tidak valid');
  }

  const [{ data: profile }, { data: member }] = await Promise.all([
    admin.from('user_profiles').select('tenant_id,is_active').eq('user_id', user.id).maybeSingle(),
    admin.from('branch_members').select('role,is_active').eq('user_id', user.id).eq('branch_id', branchId).maybeSingle(),
  ]);
  if (!profile?.is_active || !member?.is_active || !MUTATE_ROLES.includes(member.role)) {
    return fail(403, 'Akun tidak memiliki izin mengatur topping outlet ini');
  }

  const { data: groups, error: groupError } = await admin.from('condiment_groups')
    .select('id').eq('tenant_id', profile.tenant_id).eq('branch_id', branchId);
  if (groupError) return fail(500, 'Daftar topping gagal dibaca');
  const groupIds = (groups || []).map((group) => group.id);
  if (!groupIds.length) return fail(404, 'Topping tidak ditemukan di outlet ini');

  const isAvailable = restoreAll || payload.isAvailable === true;
  const update = admin.from('condiment_options').update({ is_available: isAvailable }).in('group_id', groupIds);
  const { data: updated, error } = await (restoreAll ? update.eq('is_available', false) : update.eq('id', optionId)).select('id');
  if (error) return fail(500, 'Status topping gagal disimpan');
  if (!restoreAll && !updated?.length) return fail(404, 'Topping sudah berubah. Muat ulang halaman lalu coba lagi.');
  return { status: 200, data: { optionIds: (updated || []).map((option) => String(option.id)), isAvailable } };
}
