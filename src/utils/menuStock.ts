import type { MenuItem, Order, RawMaterial } from '../types/pos';

export interface UnpaidStockReservationSummary {
  reservedMenuPortions: Map<string, number>;
  reservedRawMaterials: Map<string, number>;
  takeAwayReservedItemCount: number;
}

/**
 * Menghitung jumlah porsi menu & bahan baku yang sedang TERKUNCI (Reserved)
 * pada seluruh pesanan aktif yang masih UNPAID (belum dibayar dan belum CANCELLED).
 *
 * Begitu pesanan berubah menjadi PAID, pesanan keluar dari himpunan ini pada saat
 * yang sama dengan pemotongan fisik `deduct_order_inventory`, sehingga stok tidak
 * pernah terpotong dua kali. Begitu pesanan CANCELLED, reservasi langsung lepas.
 */
export function computeUnpaidStockReservations(
  menuItems: readonly MenuItem[],
  activeOrders: readonly Pick<Order, 'id' | 'type' | 'status' | 'paymentStatus' | 'items'>[] = [],
  excludeOrderId?: string,
): UnpaidStockReservationSummary {
  const reservedMenuPortions = new Map<string, number>();
  const reservedRawMaterials = new Map<string, number>();
  let takeAwayReservedItemCount = 0;

  if (!activeOrders.length) {
    return { reservedMenuPortions, reservedRawMaterials, takeAwayReservedItemCount };
  }

  const menuById = new Map(menuItems.map((menu) => [menu.id, menu]));

  for (const order of activeOrders) {
    if (!order || order.id === excludeOrderId) continue;
    if (order.status === 'CANCELLED' || order.paymentStatus !== 'UNPAID') continue;

    for (const item of order.items || []) {
      const qty = Math.max(0, Number(item.quantity) || 0);
      if (qty <= 0) continue;

      if (order.type === 'TAKE_AWAY') {
        takeAwayReservedItemCount += qty;
      }

      const menuId = String(item.menuId || '');
      if (!menuId) continue;
      reservedMenuPortions.set(menuId, (reservedMenuPortions.get(menuId) || 0) + qty);

      const menu = menuById.get(menuId);
      if (!menu) continue;
      for (const ingredient of menu.ingredients || []) {
        if (
          ingredient.isCustom
          || !ingredient.rawMaterialId
          || !Number.isFinite(ingredient.amountNeeded)
          || ingredient.amountNeeded <= 0
        ) {
          continue;
        }
        reservedRawMaterials.set(
          ingredient.rawMaterialId,
          (reservedRawMaterials.get(ingredient.rawMaterialId) || 0) + ingredient.amountNeeded * qty,
        );
      }
    }
  }

  return { reservedMenuPortions, reservedRawMaterials, takeAwayReservedItemCount };
}

/**
 * Mengembalikan salinan daftar bahan baku setelah dikurangi reservasi aktif UNPAID.
 * Master `rawMaterials` asli untuk opname gudang tidak dimutasi.
 */
export function withReservedRawMaterials(
  rawMaterials: readonly RawMaterial[],
  menuItems: readonly MenuItem[],
  activeOrders: readonly Pick<Order, 'id' | 'type' | 'status' | 'paymentStatus' | 'items'>[] = [],
  excludeOrderId?: string,
): RawMaterial[] {
  if (!activeOrders.length) return [...rawMaterials];
  const { reservedRawMaterials, takeAwayReservedItemCount } = computeUnpaidStockReservations(
    menuItems,
    activeOrders,
    excludeOrderId,
  );
  if (reservedRawMaterials.size === 0 && takeAwayReservedItemCount === 0) {
    return [...rawMaterials];
  }

  return rawMaterials.map((material) => {
    const recipeReserved = reservedRawMaterials.get(material.id) || 0;
    const packagingReserved =
      material.group === 'KEMASAN' && (material.takeAwayUsagePerItem || 0) > 0
        ? (material.takeAwayUsagePerItem || 0) * takeAwayReservedItemCount
        : 0;
    const totalReserved = recipeReserved + packagingReserved;
    if (totalReserved <= 0) return material;
    return {
      ...material,
      stockQuantity: Math.max(0, Number(material.stockQuantity || 0) - totalReserved),
    };
  });
}

/**
 * Returns the number of complete portions that can be produced from a menu's
 * recipe. raw_materials is the operational source of truth; menu_items'
 * stock_count only remains relevant for a menu without a stock-linked recipe.
 */
export function getRecipeAvailablePortions(
  menu: MenuItem,
  rawMaterials: readonly RawMaterial[],
): number | undefined {
  if (menu.isManualPrice) return undefined;

  const stockIngredients = (menu.ingredients || []).filter((ingredient) => (
    !ingredient.isCustom
    && Boolean(ingredient.rawMaterialId)
    && Number.isFinite(ingredient.amountNeeded)
    && ingredient.amountNeeded > 0
  ));
  if (stockIngredients.length === 0) return undefined;

  const materialById = new Map(rawMaterials.map((material) => [material.id, material]));
  let availablePortions = Infinity;
  for (const ingredient of stockIngredients) {
    const material = materialById.get(ingredient.rawMaterialId);
    // Do not invent a balance when a damaged/legacy recipe points at a deleted
    // material. The editor will flag the recipe instead of showing false zero.
    if (!material) return undefined;
    availablePortions = Math.min(
      availablePortions,
      Math.floor(Math.max(0, material.stockQuantity) / ingredient.amountNeeded),
    );
  }
  return Number.isFinite(availablePortions) ? availablePortions : undefined;
}

export function getEffectiveMenuStock(
  menu: MenuItem,
  rawMaterials: readonly RawMaterial[],
  reservedMenuPortions?: ReadonlyMap<string, number>,
): number | undefined {
  const recipePortions = getRecipeAvailablePortions(menu, rawMaterials);
  if (recipePortions !== undefined) return recipePortions;
  if (menu.stockCount === undefined || menu.stockCount === null) return undefined;
  const reserved = reservedMenuPortions?.get(menu.id) || 0;
  return Math.max(0, Math.floor(Number(menu.stockCount) - reserved));
}

/**
 * Layar Inventori menampilkan stok & status TURUNAN (sudah dikurangi pesanan
 * berjalan). Menyimpan formulirnya apa adanya dulu ikut menulis "tidak tersedia"
 * ke master saat bahannya sedang 0, dan menu itu tetap mati walau stok kembali.
 * Ketersediaan hanya diubah lewat tanda habis di kasir.
 */
export function keepMenuMasterStock(edited: MenuItem, masterItems: readonly MenuItem[]): MenuItem {
  const master = masterItems.find((item) => item.id === edited.id);
  return master ? { ...edited, isAvailable: master.isAvailable, stockCount: master.stockCount } : edited;
}

/**
 * Maps catalog items for operational screens (Cashier POS, Self-Order, KDS)
 * taking into account both physical ledger balances AND active UNPAID reservations.
 * Never writes derived values back to menu_items.
 */
export function withEffectiveMenuStock(
  menuItems: readonly MenuItem[],
  rawMaterials: readonly RawMaterial[],
  activeOrders: readonly Pick<Order, 'id' | 'type' | 'status' | 'paymentStatus' | 'items'>[] = [],
  excludeOrderId?: string,
): MenuItem[] {
  const effectiveRawMaterials = activeOrders.length
    ? withReservedRawMaterials(rawMaterials, menuItems, activeOrders, excludeOrderId)
    : rawMaterials;
  const { reservedMenuPortions } = activeOrders.length
    ? computeUnpaidStockReservations(menuItems, activeOrders, excludeOrderId)
    : { reservedMenuPortions: new Map<string, number>() };

  return menuItems.map((menu) => {
    const recipeStock = getRecipeAvailablePortions(menu, effectiveRawMaterials);
    if (recipeStock !== undefined) {
      return {
        ...menu,
        stockCount: recipeStock,
        isAutoStock: true,
        isAvailable: menu.isAvailable && recipeStock > 0,
      };
    }
    if (menu.stockCount !== undefined && menu.stockCount !== null && menu.trackStock !== false) {
      const remaining = Math.max(0, Math.floor(Number(menu.stockCount) - (reservedMenuPortions.get(menu.id) || 0)));
      return {
        ...menu,
        stockCount: remaining,
        isAvailable: menu.isAvailable && remaining > 0,
      };
    }
    return menu;
  });
}
