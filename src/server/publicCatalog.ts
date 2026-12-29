import type { SupabaseClient } from '@supabase/supabase-js';
import { loadServerUnpaidReservations } from './stockReservation';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Hanya yang tampil di halaman tamu. Pengaturan absen (titik GPS), jadwal staf,
// batas PIN, dan keuangan tidak boleh ikut ke siapa pun yang memegang link QR.
const PUBLIC_PROFILE_KEY = /^(landing|promoBanner|googleReview|wallpaper)|^(name|tagline|address|phone|instagram|tiktok|logoUrl|weeklyOffNotice)$/;
const publicProfileFields = (source: unknown): Record<string, unknown> => Object.fromEntries(
  Object.entries((source || {}) as Record<string, unknown>).filter(([key]) => PUBLIC_PROFILE_KEY.test(key)),
);

export async function getPublicCatalog(branchId: string, admin: SupabaseClient, tenantId?: string, branchRouteCode?: string) {
  const normalizedRouteCode = String(branchRouteCode || '').trim();
  if (!UUID_PATTERN.test(branchId) && !/^\d{2,4}$/.test(normalizedRouteCode)) return { status: 400, data: { error: 'Outlet tidak valid' } };
  if (tenantId && !UUID_PATTERN.test(tenantId)) return { status: 400, data: { error: 'Tenant tidak valid' } };
  let resolvedBranchId = UUID_PATTERN.test(branchId) ? branchId : '';
  if (!resolvedBranchId && normalizedRouteCode) {
    const routeResult = await admin.from('branch_operational_config')
      .select('branch_id')
      .eq('public_order_slug', normalizedRouteCode)
      .maybeSingle();
    if (!routeResult.error && routeResult.data?.branch_id) resolvedBranchId = routeResult.data.branch_id;
  }
  let branchQuery = admin.from('branches').select('id,tenant_id,name,code,address,is_active');
  branchQuery = resolvedBranchId
    ? branchQuery.eq('id', resolvedBranchId)
    : branchQuery.ilike('code', `%-${normalizedRouteCode}`);
  if (tenantId) branchQuery = branchQuery.eq('tenant_id', tenantId);
  const { data: branch, error: branchError } = await branchQuery.eq('is_active', true).limit(1).maybeSingle();
  if (branchError) throw branchError;
  if (!branch?.is_active) return { status: 404, data: { error: 'Outlet tidak tersedia' } };
  const results = await Promise.all([
    admin.from('menu_items').select('id,name,category,price,image_url,description,stock_count,sort_order,is_available').eq('branch_id', branch.id).order('sort_order'),
    admin.from('restaurant_tables').select('id,number,capacity,status,self_order_enabled,active_order_id').eq('branch_id', branch.id).order('number'),
    admin.from('condiment_groups').select('*, condiment_options(*)').eq('branch_id', branch.id).eq('is_active', true).order('sort_order'),
    admin.from('tenant_config').select('*').eq('tenant_id', branch.tenant_id).maybeSingle(),
    admin.from('branch_operational_config').select('self_order_base_url,profile_overrides,condiment_scopes').eq('branch_id', branch.id).maybeSingle(),
    admin.from('cashier_shifts').select('id,status,opened_at').eq('branch_id', branch.id).in('status', ['OPEN', 'HANDOVER']).order('opened_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  // Gangguan database tidak boleh terbaca sebagai "menu kosong" atau "kasir tutup".
  const failed = results.find((result) => result.error);
  if (failed) throw failed.error;
  const [{ data: menus }, { data: tables }, { data: groups }, { data: config }, { data: branchConfig }, { data: activeShift }] = results;
  const scopes = (branchConfig?.condiment_scopes || (config?.kds_config as any)?.condimentScopes || {}) as Record<string, {
    targetProductIds?: string[];
    targetProductNames?: string[];
    allSelectedLabel?: string;
    selfOrderRole?: 'NONE' | 'BROTH' | 'FILLING';
    selfOrderDefaultOptions?: string[];
    selfOrderBaksoOnlyOptions?: string[];
    selfOrderCampurOptions?: string[];
    quickPresets?: Array<{ id: string; name: string; options: string[]; kitchenLabel?: string }>;
    disabledQuickPresets?: Array<'BAKSO_ONLY' | 'CAMPUR'>;
  }>;
  const tenantProfile = config ? {
    name: config.display_name || branch.name,
    tagline: config.tagline || '',
    address: branch.address || config.address || '',
    phone: config.phone || '',
    instagram: config.instagram || '',
    tiktok: config.tiktok || '',
    logoUrl: config.logo_url || '',
    ...publicProfileFields(config.landing_page),
  } : null;
  const publicProfile = tenantProfile
    ? { ...tenantProfile, ...publicProfileFields(branchConfig?.profile_overrides), isSelfOrderEnabled: true }
    : null;
  const menuIds = (menus || []).map((row) => row.id);
  const [{ data: ingredientRows }, unpaidReservation] = await Promise.all([
    menuIds.length
      ? await admin
        .from('menu_item_ingredients')
        .select('menu_item_id,raw_material_id,amount_needed,raw_materials(stock_quantity)')
        .in('menu_item_id', menuIds)
      : Promise.resolve({ data: [] as any[] }),
    loadServerUnpaidReservations(admin, branch.id),
  ]);
  const reservedRawById = unpaidReservation.reservedByRawId;
  const unavailableByInventory = new Set<string>();
  const recipeLinkedMenuIds = new Set<string>();
  for (const ingredient of ingredientRows || []) {
    // Bahan custom menambah HPP, tetapi memang tidak memiliki saldo inventory.
    // Hanya resep yang menunjuk raw_material yang menentukan stok menu.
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
  const availableMenuIds = new Set((menus || []).filter((row) => {
    const reservedMenuQty = unpaidReservation.reservedByMenuId.get(row.id) || 0;
    const effectiveMenuStock =
      row.stock_count === null || row.stock_count === undefined
        ? null
        : Math.max(0, Number(row.stock_count) - reservedMenuQty);
    // Menu yang ditandai habis tetap tampil dengan label "Habis", bukan hilang.
    return row.is_available !== false && (
      (recipeLinkedMenuIds.has(row.id) || effectiveMenuStock === null || effectiveMenuStock > 0)
      && !unavailableByInventory.has(row.id)
    );
  }).map((row) => row.id));
  return {
    status: 200,
    data: {
      branch: { id: branch.id, name: branch.name, code: branch.code, address: branch.address || '' },
      operationalConfig: {
        branchId: branch.id,
        tenantId: branch.tenant_id,
        selfOrderEnabled: true,
        selfOrderBaseUrl: branchConfig?.self_order_base_url || '',
        publicOrderSlug: normalizedRouteCode || '',
        profileOverrides: publicProfileFields(branchConfig?.profile_overrides),
      },
      isShiftActive: Boolean(activeShift?.id),
      profile: publicProfile,
      menuItems: (menus || []).filter((row) => !/^(menu tambahan )?lain(ya|nya)$/i.test(String(row.name).trim())).map((row) => ({
        id: row.id, name: row.name, category: row.category, price: Number(row.price), image: row.image_url || '',
        description: row.description || '', hppCost: 0, ingredients: [], isAvailable: availableMenuIds.has(row.id),
      })),
      tables: (tables || []).map((row) => ({
        id: row.id,
        number: row.number,
        capacity: row.capacity,
        // ID order tidak dikirim: dengannya orang luar bisa membaca nama dan isi pesanan.
        status: row.active_order_id ? 'OCCUPIED' : row.status,
        isSelfOrderEnabled: row.self_order_enabled,
        branchId: branch.id,
      })),
      condimentGroups: (groups || []).map((row) => ({
        id: row.id, name: row.name, mode: row.mode, required: row.required, isRequired: row.required, minSelect: row.min_select, maxSelect: row.max_select,
        targetCategories: row.target_categories || [],
        targetProductIds: scopes[row.id]?.targetProductIds || [],
        targetProductNames: scopes[row.id]?.targetProductNames || [],
        allSelectedLabel: String(scopes[row.id]?.allSelectedLabel || '').trim().toUpperCase() || undefined,
        selfOrderRole: scopes[row.id]?.selfOrderRole,
        selfOrderDefaultOptions: scopes[row.id]?.selfOrderDefaultOptions || [],
        selfOrderBaksoOnlyOptions: scopes[row.id]?.selfOrderBaksoOnlyOptions || [],
        selfOrderCampurOptions: scopes[row.id]?.selfOrderCampurOptions || [],
        quickPresets: Array.isArray(scopes[row.id]?.quickPresets)
          ? scopes[row.id]!.quickPresets!.flatMap((preset, index) => {
              if (!preset || typeof preset !== 'object') return [];
              const name = String(preset.name || '').trim().toUpperCase();
              const options = Array.isArray(preset.options)
                ? preset.options.map((option) => String(option || '').trim()).filter(Boolean)
                : [];
              if (!name || !options.length) return [];
              return [{
                id: String(preset.id || `preset-${index + 1}`),
                name,
                options,
                kitchenLabel: String(preset.kitchenLabel || '').trim().toUpperCase() || undefined,
              }];
            })
          : [],
        disabledQuickPresets: Array.isArray(scopes[row.id]?.disabledQuickPresets)
          ? Array.from(new Set(scopes[row.id]!.disabledQuickPresets!.filter((preset) => preset === 'BAKSO_ONLY' || preset === 'CAMPUR')))
          : [],
        isActive: row.is_active, options: (row.condiment_options || []).sort((a: any, b: any) => a.sort_order - b.sort_order).map((option: any) => ({ id: option.id, name: option.name, price: Number(option.price), isAvailable: option.is_available })),
      })),
    },
  };
}
