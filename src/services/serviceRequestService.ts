import { getSupabase } from '../lib/supabase';

export type ServiceRequestType = 'CALL_WAITER' | 'ADD_ORDER' | 'BILL' | 'OTHER';

export interface TableServiceRequest {
  id: string;
  tableNumber: string;
  requestType: ServiceRequestType;
  note: string;
  createdAt: string;
}

export const SERVICE_REQUEST_LABEL: Record<ServiceRequestType, string> = {
  CALL_WAITER: 'Panggil pelayan',
  ADD_ORDER: 'Mau tambah pesanan',
  BILL: 'Minta bill / bayar',
  OTHER: 'Butuh bantuan',
};

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Dipanggil dari HP pelanggan (tanpa login). */
export async function sendTableServiceRequest(input: {
  branchId: string;
  tableNumber: string;
  requestType: ServiceRequestType;
  note?: string;
}): Promise<{ ok: boolean; message: string }> {
  const res = await fetch('/api/public-service-request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Panggilan gagal dikirim');
  return { ok: true, message: data.message || 'Pelayan segera datang.' };
}

export async function listOpenServiceRequests(branchId: string): Promise<TableServiceRequest[]> {
  const res = await fetch(`/api/service-requests?branchId=${encodeURIComponent(branchId)}`, { headers: await authHeaders() });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.requests) ? data.requests : [];
}

export async function resolveServiceRequest(branchId: string, id: string): Promise<void> {
  const res = await fetch('/api/service-requests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ branchId, id, action: 'RESOLVE' }),
  });
  if (!res.ok) throw new Error('Gagal menandai selesai');
}
