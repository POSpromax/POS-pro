import type { SupabaseClient } from '@supabase/supabase-js';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TYPES = new Set(['CALL_WAITER', 'ADD_ORDER', 'BILL', 'OTHER']);
/** Satu meja tidak bisa membanjiri kasir: panggilan sejenis < 45 detik digabung. */
export const SERVICE_REQUEST_COOLDOWN_MS = 45_000;
export const SERVICE_REQUEST_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type Result = { status: number; data: Record<string, unknown> };

/**
 * POST publik dari HP pelanggan (tanpa login). Validasi: cabang aktif, meja ada
 * dan self-order aktif. Panggilan berulang dari meja yang sama dalam jeda
 * cooldown tidak membuat baris baru (anti-spam / iseng).
 */
export async function createPublicServiceRequest(payload: Record<string, unknown>, admin: SupabaseClient): Promise<Result> {
  const branchId = String(payload.branchId || '');
  const tableNumber = String(payload.tableNumber || '').trim().slice(0, 20);
  const requestType = String(payload.requestType || 'CALL_WAITER').toUpperCase();
  const note = String(payload.note || '').trim().slice(0, 200) || null;
  if (!UUID_PATTERN.test(branchId) || !tableNumber) return { status: 400, data: { error: 'Outlet atau nomor meja tidak valid' } };
  if (!REQUEST_TYPES.has(requestType)) return { status: 400, data: { error: 'Jenis permintaan tidak dikenal' } };

  const { data: branch } = await admin.from('branches').select('id,tenant_id,is_active').eq('id', branchId).maybeSingle();
  if (!branch?.is_active) return { status: 404, data: { error: 'Outlet tidak ditemukan' } };

  const { data: table } = await admin
    .from('restaurant_tables')
    .select('id,number,self_order_enabled')
    .eq('branch_id', branchId)
    .eq('number', tableNumber)
    .maybeSingle();
  if (!table || table.self_order_enabled === false) {
    return { status: 404, data: { error: `Meja ${tableNumber} sedang tidak aktif. Silakan panggil kasir langsung.` } };
  }

  const since = new Date(Date.now() - SERVICE_REQUEST_COOLDOWN_MS).toISOString();
  const { data: recent } = await admin
    .from('table_service_requests')
    .select('id,created_at')
    .eq('branch_id', branchId)
    .eq('table_id', table.id)
    .eq('request_type', requestType)
    .eq('status', 'OPEN')
    .gte('created_at', since)
    .limit(1)
    .maybeSingle();
  if (recent) {
    return { status: 200, data: { ok: true, deduplicated: true, message: 'Panggilan sudah diterima kasir. Mohon tunggu sebentar.' } };
  }

  const { error } = await admin.from('table_service_requests').insert({
    tenant_id: branch.tenant_id,
    branch_id: branchId,
    table_id: table.id,
    table_number: String(table.number),
    request_type: requestType,
    note,
  });
  if (error) {
    if ((error as any).code === '42P01') return { status: 503, data: { error: 'Layanan panggil pelayan belum aktif' } };
    return { status: 500, data: { error: 'Panggilan gagal dikirim. Coba lagi.' } };
  }
  return { status: 200, data: { ok: true, message: 'Pelayan segera datang ke meja Anda.' } };
}

/** GET daftar panggilan terbuka / POST RESOLVE oleh staf cabang. */
export async function handleStaffServiceRequests(
  method: string,
  payload: Record<string, unknown>,
  accessToken: string,
  admin: SupabaseClient,
): Promise<Result> {
  const branchId = String(payload.branchId || '');
  if (!UUID_PATTERN.test(branchId)) return { status: 400, data: { error: 'Outlet tidak valid' } };
  const actor = await resolveBranchActor(admin, accessToken, branchId, method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0);
  if (!actor) return { status: 401, data: { error: 'Sesi telah berakhir' } };

  if (method === 'GET') {
    const { data, error } = await admin
      .from('table_service_requests')
      .select('id,table_number,request_type,note,status,created_at')
      .eq('branch_id', branchId)
      .eq('status', 'OPEN')
      .gte('created_at', new Date(Date.now() - 6 * 3600_000).toISOString())
      .order('created_at', { ascending: true })
      .limit(30);
    if (error) return { status: (error as any).code === '42P01' ? 200 : 500, data: { requests: [] } };
    return {
      status: 200,
      data: {
        requests: (data || []).map((r: any) => ({
          id: r.id,
          tableNumber: r.table_number,
          requestType: r.request_type,
          note: r.note || '',
          createdAt: r.created_at,
        })),
      },
    };
  }

  if (method === 'POST' && String(payload.action || '').toUpperCase() === 'RESOLVE') {
    const id = String(payload.id || '');
    if (!UUID_PATTERN.test(id)) return { status: 400, data: { error: 'ID panggilan tidak valid' } };
    const { error } = await admin
      .from('table_service_requests')
      .update({ status: 'DONE', resolved_at: new Date().toISOString(), resolved_by: actor.userId })
      .eq('id', id)
      .eq('branch_id', branchId);
    if (error) return { status: 500, data: { error: 'Gagal menandai selesai' } };
    // Retensi: panggilan selesai > 30 hari tidak punya kegunaan operasional.
    // Gagal bersih-bersih tidak boleh menggagalkan aksi kasir.
    const { error: purgeError } = await admin
      .from('table_service_requests')
      .delete()
      .eq('branch_id', branchId)
      .eq('status', 'DONE')
      .lt('created_at', new Date(Date.now() - SERVICE_REQUEST_RETENTION_MS).toISOString());
    if (purgeError) console.warn('[SERVICE REQUEST] retensi gagal:', purgeError.code);
    return { status: 200, data: { ok: true } };
  }

  return { status: 405, data: { error: 'Method not allowed' } };
}
