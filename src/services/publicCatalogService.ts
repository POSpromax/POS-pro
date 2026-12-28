import type { Branch, BranchOperationalConfig, CondimentGroup, MenuItem, RestaurantProfile, RestaurantTable } from '../types/pos';

export interface PublicCatalogContext {
  branch: Branch;
  profile: Partial<RestaurantProfile> | null;
  operationalConfig: BranchOperationalConfig;
  menuItems: MenuItem[];
  tables: RestaurantTable[];
  condimentGroups: CondimentGroup[];
  isShiftActive: boolean;
}

export interface PublicSelfOrderStatus {
  branchId: string;
  isShiftActive: boolean;
  availableMenuIds: string[];
  /** Topping/condiment yang ditandai habis; tidak ada bila server gagal membacanya. */
  unavailableOptionIds?: string[];
  tables: RestaurantTable[];
  serverTime: string;
}

export async function getPublicCatalogContext(branchId?: string, tenantId?: string, branchCode?: string): Promise<PublicCatalogContext> {
  const query = new URLSearchParams();
  if (branchId) query.set('branchId', branchId);
  if (tenantId) query.set('tenantId', tenantId);
  if (branchCode) query.set('branchCode', branchCode);
  const response = await fetch(`/api/public-catalog?${query.toString()}`);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Katalog self-order tidak tersedia'), { status: response.status });
  return data as PublicCatalogContext;
}

export async function getPublicSelfOrderStatus(branchId?: string, branchCode?: string): Promise<PublicSelfOrderStatus> {
  const query = new URLSearchParams();
  if (branchId) query.set('branchId', branchId);
  if (branchCode) query.set('branchCode', branchCode);
  const response = await fetch(`/api/public-status?${query.toString()}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Status self-order tidak tersedia');
  return data as PublicSelfOrderStatus;
}
