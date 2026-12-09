import type { SupabaseClient } from '@supabase/supabase-js';

export interface ServerUnpaidReservation {
  reservedByMenuId: Map<string, number>;
  reservedByRawId: Map<string, number>;
  takeAwayItemCount: number;
}

/**
 * Membaca reservasi stok dari seluruh order aktif yang masih UNPAID (dan belum
 * CANCELLED) di satu cabang, termasuk akumulasi bahan baku lintas-menu (misal
 * Bakso Besar dan Bakso Kecil yang berbagi bahan adonan bakso yang sama).
 */
export async function loadServerUnpaidReservations(
  admin: SupabaseClient,
  branchId: string,
  excludeOrderId?: string,
): Promise<ServerUnpaidReservation> {
  const reservedByMenuId = new Map<string, number>();
  const reservedByRawId = new Map<string, number>();
  let takeAwayItemCount = 0;

  const { data: unpaidOrders, error } = await admin
    .from('orders')
    .select('id,order_type,order_items!order_items_order_id_fkey(menu_item_id,quantity)')
    .eq('branch_id', branchId)
    .eq('payment_status', 'UNPAID')
    .neq('status', 'CANCELLED');

  if (error || !unpaidOrders) {
    return { reservedByMenuId, reservedByRawId, takeAwayItemCount };
  }

  for (const row of unpaidOrders as any[]) {
    if (!row || (excludeOrderId && row.id === excludeOrderId)) continue;
    const isTakeAway = row.order_type === 'TAKE_AWAY';
    const items = Array.isArray(row.order_items) ? row.order_items : [];
    for (const item of items) {
      const qty = Math.max(0, Number(item?.quantity) || 0);
      if (qty <= 0) continue;
      if (isTakeAway) takeAwayItemCount += qty;
      const menuId = String(item?.menu_item_id || '');
      if (menuId) {
        reservedByMenuId.set(menuId, (reservedByMenuId.get(menuId) || 0) + qty);
      }
    }
  }

  if (reservedByMenuId.size > 0) {
    const { data: reservedIngredients } = await admin
      .from('menu_item_ingredients')
      .select('menu_item_id,raw_material_id,amount_needed')
      .in('menu_item_id', [...reservedByMenuId.keys()]);

    for (const row of (reservedIngredients || []) as any[]) {
      if (!row?.raw_material_id) continue;
      const menuQty = reservedByMenuId.get(row.menu_item_id) || 0;
      if (menuQty <= 0) continue;
      const needed = Number(row.amount_needed || 0) * menuQty;
      if (needed > 0) {
        reservedByRawId.set(row.raw_material_id, (reservedByRawId.get(row.raw_material_id) || 0) + needed);
      }
    }
  }

  return { reservedByMenuId, reservedByRawId, takeAwayItemCount };
}
