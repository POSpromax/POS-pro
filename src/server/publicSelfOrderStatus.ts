import type { SupabaseClient } from '@supabase/supabase-js';
import { loadServerUnpaidReservations } from './stockReservation';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function resolveBranchId(
  branchId: string,
  branchRouteCode: string,
  admin: SupabaseClient,
): Promise<string> {
  if (UUID_PATTERN.test(branchId)) return branchId;
  if (!/^\d{2,4}$/.test(branchRouteCode)) return '';

  const { data } = await admin
    .from('branch_operational_config')
    .select('branch_id')
    .eq('public_order_slug', branchRouteCode)
    .maybeSingle();
  if (data?.branch_id) return String(data.branch_id);

  // Kompatibilitas konfigurasi lama: public catalog juga menerima suffix kode
  // cabang (BGR-01 -> 01). Tetap batasi ke satu cabang aktif dan jangan pernah
  // memakai cabang aktif dari browser/session sebagai fallback publik.
  const { data: legacyBranch } = await admin
    .from('branches')
    .select('id')
    .ilike('code', `%-${branchRouteCode}`)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  return String(legacyBranch?.id || '');
}

/**
 * Snapshot publik berukuran kecil untuk halaman QR.
 *
 * Katalog lengkap (profil, gambar, condiment) hanya perlu dimuat saat halaman
 * dibuka. Polling operasional cukup membaca shift, meja, dan ketersediaan menu.
 * Checkout tetap melakukan validasi atomik sehingga snapshot ini bukan sumber
 * otorisasi dan tidak dapat menyebabkan meja ganda.
 */
export async function getPublicSelfOrderStatus(
  branchId: string,
  admin: SupabaseClient,
  branchRouteCode?: string,
) {
  const routeCode = String(branchRouteCode || '').trim();
  const resolvedBranchId = await resolveBranchId(String(branchId || ''), routeCode, admin);
  if (!UUID_PATTERN.test(resolvedBranchId)) {
    return { status: 400, data: { error: 'Outlet tidak valid' } };
  }

  const { data: branch, error: branchError } = await admin
    .from('branches')
    .select('id,is_active')
    .eq('id', resolvedBranchId)
    .maybeSingle();
  if (branchError) throw branchError;
  if (!branch?.is_active) return { status: 404, data: { error: 'Outlet tidak tersedia' } };

  const [tablesResult, shiftResult, menusResult, { data: unavailableOptions }] = await Promise.all([
    admin
      .from('restaurant_tables')
      .select('id,number,capacity,status,self_order_enabled,active_order_id')
      .eq('branch_id', resolvedBranchId)
      .order('number'),
    admin
      .from('cashier_shifts')
      .select('id')
      .eq('branch_id', resolvedBranchId)
      .in('status', ['OPEN', 'HANDOVER'])
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('menu_items')
      .select('id,stock_count,is_available')
      .eq('branch_id', resolvedBranchId),
    admin
      .from('condiment_options')
      .select('id,condiment_groups!inner(branch_id)')
      .eq('condiment_groups.branch_id', resolvedBranchId)
      .eq('is_available', false),
  ]);
  // Gangguan database tidak boleh terbaca sebagai "kasir tutup"; klien
  // mempertahankan status terakhirnya bila endpoint ini gagal.
  const failed = tablesResult.error || shiftResult.error || menusResult.error;
  if (failed) throw failed;
  const tables = tablesResult.data;
  const activeShift = shiftResult.data;
  const menus = menusResult.data;

  const businessEnabledMenus = (menus || []).filter((menu) => menu.is_available !== false);
  const menuIds = businessEnabledMenus.map((menu) => menu.id);
  const [{ data: ingredientRows }, unpaidReservation] = await Promise.all([
    menuIds.length
      ? admin
        .from('menu_item_ingredients')
        .select('menu_item_id,raw_material_id,amount_needed,raw_materials(stock_quantity)')
        .in('menu_item_id', menuIds)
      : Promise.resolve({ data: [] as any[] }),
    loadServerUnpaidReservations(admin, resolvedBranchId),
  ]);
  const reservedRawById = unpaidReservation.reservedByRawId;

  const unavailableByInventory = new Set<string>();
  const recipeLinkedMenuIds = new Set<string>();
  for (const ingredient of ingredientRows || []) {
    const rawId = (ingredient as any).raw_material_id;
    if (!rawId) continue;
    recipeLinkedMenuIds.add((ingredient as any).menu_item_id);
    const material = Array.isArray((ingredient as any).raw_materials)
      ? (ingredient as any).raw_materials[0]
      : (ingredient as any).raw_materials;
    const effectiveRawQty = Math.max(
      0,
      Number(material?.stock_quantity || 0) - (reservedRawById.get(rawId) || 0),
    );
    if (!material || effectiveRawQty < Number((ingredient as any).amount_needed || 0)) {
      unavailableByInventory.add((ingredient as any).menu_item_id);
    }
  }

  const availableMenuIds = businessEnabledMenus
    .filter((menu) => {
      const reservedMenuQty = unpaidReservation.reservedByMenuId.get(menu.id) || 0;
      const effectiveMenuStock =
        menu.stock_count === null || menu.stock_count === undefined
          ? null
          : Math.max(0, Number(menu.stock_count) - reservedMenuQty);
      return (
        (recipeLinkedMenuIds.has(menu.id) || effectiveMenuStock === null || effectiveMenuStock > 0)
        && !unavailableByInventory.has(menu.id)
      );
    })
    .map((menu) => menu.id);

  return {
    status: 200,
    data: {
      branchId: resolvedBranchId,
      isShiftActive: Boolean(activeShift?.id),
      availableMenuIds,
      // undefined bila gagal dibaca: klien mempertahankan status terakhir.
      unavailableOptionIds: unavailableOptions?.map((option) => String(option.id)),
      tables: (tables || []).map((table) => ({
        id: table.id,
        number: table.number,
        capacity: table.capacity,
        status: table.active_order_id ? 'OCCUPIED' : table.status,
        isSelfOrderEnabled: table.self_order_enabled,
        branchId: resolvedBranchId,
      })),
      serverTime: new Date().toISOString(),
    },
  };
}
