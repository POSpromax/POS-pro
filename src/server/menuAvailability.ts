import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBranchId } from '../utils/branchId';
import { resolveBranchActor } from './requestAuthorization';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MUTATE_ROLES = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'];

/**
 * Pintasan kasir: tandai satu menu habis/tersedia.
 *
 * Hanya menyentuh `menu_items.is_available`. Berlaku walau stok otomatis dari
 * resep masih menunjukkan sisa, dan tidak mengubah angka stok apa pun.
 */
export async function handleMenuAvailabilityRequest(
  payload: Record<string, unknown>,
  accessToken: string,
  admin: SupabaseClient,
) {
  const fail = (status: number, error: string) => ({ status, data: { error } });
  if (!accessToken) return fail(401, 'Tidak terautentikasi');
  const branchId = normalizeBranchId(String(payload.branchId || ''));
  if (!UUID_PATTERN.test(branchId)) return fail(400, 'ID outlet tidak valid. Muat ulang lalu coba kembali.');
  const menuId = String(payload.menuId || '');
  if (!UUID_PATTERN.test(menuId) || typeof payload.isAvailable !== 'boolean') {
    return fail(400, 'Menu atau statusnya tidak valid');
  }

  const actor = await resolveBranchActor(admin, accessToken, branchId, 0);
  if (!actor) return fail(401, 'Sesi tidak valid untuk outlet ini');
  if (!MUTATE_ROLES.includes(actor.role || '')) return fail(403, 'Akun tidak memiliki izin mengatur menu outlet ini');

  const { data: updated, error } = await admin.from('menu_items')
    .update({ is_available: payload.isAvailable })
    .eq('id', menuId)
    .eq('branch_id', branchId)
    .eq('tenant_id', actor.tenantId)
    .select('id');
  if (error) return fail(500, 'Status menu gagal disimpan');
  if (!updated?.length) return fail(404, 'Menu sudah berubah. Muat ulang halaman lalu coba lagi.');
  return { status: 200, data: { menuId, isAvailable: payload.isAvailable } };
}
