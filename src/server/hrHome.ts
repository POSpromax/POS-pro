import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Cabang HR tenant (migration 074): rumah tunggal profil gaji, periode, slip,
 * bonus, dan kebijakan HR untuk SELURUH cabang. Absensi, izin, dan kasbon tetap
 * menyimpan cabang asal sebagai jejak, tetapi dihitung di cabang HR.
 *
 * Bila kolom belum ada (migration 074 belum diterapkan) atau belum diisi,
 * kembali ke `fallbackBranchId` sehingga perilaku lama tetap berjalan.
 */
export async function resolveHrBranchId(
  admin: SupabaseClient,
  tenantId: string,
  fallbackBranchId: string,
): Promise<string> {
  const { data, error } = await admin
    .from('tenants')
    .select('hr_branch_id')
    .eq('id', tenantId)
    .maybeSingle();
  const candidate = !error ? (data as { hr_branch_id?: string | null } | null)?.hr_branch_id : null;
  if (!candidate) return fallbackBranchId;
  const { data: branch } = await admin
    .from('branches')
    .select('id,tenant_id,is_active')
    .eq('id', candidate)
    .maybeSingle();
  return branch && branch.tenant_id === tenantId && branch.is_active ? candidate : fallbackBranchId;
}
