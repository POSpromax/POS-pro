import { createClient } from '@supabase/supabase-js';
import { handleIncomingMerchantWebhook } from '../../src/server/merchantOpenPlatform';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export const config = { runtime: 'edge' };

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serverKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serverKey) return json({ error: 'Server webhook merchant belum dikonfigurasi' }, 503);

  const url = new URL(request.url);
  const platform = url.searchParams.get('platform') || url.pathname.split('/').pop() || '';
  const branchId = url.searchParams.get('branchId') || undefined;
  const rawBody = await request.text();
  const headers: Record<string, string | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const admin = createClient(supabaseUrl, serverKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const result = await handleIncomingMerchantWebhook(platform, rawBody, headers, branchId, admin);
  return json(result.data, result.status);
}
