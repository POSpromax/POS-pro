import type { SupabaseClient } from '@supabase/supabase-js';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';

export type MerchantPlatform = 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD';

const PLATFORMS: readonly MerchantPlatform[] = ['GRABFOOD', 'SHOPEEFOOD', 'GOFOOD'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MANAGEMENT_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']);

export interface NormalizedMerchantItem {
  externalItemId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  notes?: string;
  modifiers?: Array<{ groupName: string; options: string[] }>;
}

export interface NormalizedMerchantWebhookOrder {
  platform: MerchantPlatform;
  eventType: 'ORDER_CREATED' | 'ORDER_CANCELLED' | 'DRIVER_ASSIGNED' | 'PING';
  idempotencyKey: string;
  externalStoreId?: string;
  externalOrderId: string;
  shortOrderCode: string;
  pinCode?: string;
  customerName: string;
  customerNotes?: string;
  driverName?: string;
  driverPlate?: string;
  items: NormalizedMerchantItem[];
  grossAmount?: number;
  commissionAmount?: number;
  netPayoutAmount?: number;
}

export interface MerchantIntegrationSummary {
  platform: MerchantPlatform;
  externalStoreId: string;
  clientId: string;
  isEnabled: boolean;
  connectionStatus: 'NOT_CONFIGURED' | 'SANDBOX_READY' | 'CONNECTED' | 'PAUSED' | 'ERROR';
  autoAcceptOrders: boolean;
  syncStockEnabled: boolean;
  syncKitchenReady: boolean;
  storeOnlineStatus: 'OPEN' | 'BUSY' | 'CLOSED';
  platformFeePercent: number;
  markupPercent: number;
  webhookSecretConfigured: boolean;
  /** Asal secret yang dipakai: diisi per cabang dari Settings, env server, atau belum ada. */
  webhookSecretSource?: 'BRANCH' | 'ENV' | 'NONE';
  /** Hanya 4 karakter terakhir; nilai rahasia tidak pernah dikirim ke klien. */
  webhookSecretHint?: string;
  clientSecretConfigured?: boolean;
  oauthCredentialsConfigured: boolean;
  lastWebhookAt: string | null;
  lastError: string | null;
}

export function resolveMerchantPlatform(raw: unknown): MerchantPlatform | null {
  const upper = String(raw || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (upper === 'GRAB' || upper === 'GRABFOOD' || upper === 'GRABMERCHANT') return 'GRABFOOD';
  if (upper === 'SHOPEE' || upper === 'SHOPEEFOOD' || upper === 'SHOPEEMERCHANT') return 'SHOPEEFOOD';
  if (upper === 'GOJEK' || upper === 'GOFOOD' || upper === 'GOBIZ') return 'GOFOOD';
  return null;
}

function getPlatformEnvStatus(platform: MerchantPlatform) {
  if (platform === 'GRABFOOD') {
    return {
      webhookSecret: process.env.GRABFOOD_WEBHOOK_SECRET || '',
      oauthReady: Boolean(process.env.GRABFOOD_CLIENT_ID && process.env.GRABFOOD_CLIENT_SECRET),
    };
  }
  if (platform === 'SHOPEEFOOD') {
    return {
      webhookSecret: process.env.SHOPEEFOOD_WEBHOOK_SECRET || '',
      oauthReady: Boolean(process.env.SHOPEEFOOD_PARTNER_ID && process.env.SHOPEEFOOD_PARTNER_KEY),
    };
  }
  return {
    webhookSecret: process.env.GOFOOD_WEBHOOK_SECRET || '',
    oauthReady: Boolean(process.env.GOBIZ_CLIENT_ID && process.env.GOBIZ_CLIENT_SECRET),
  };
}

const PLATFORM_SLUG: Record<MerchantPlatform, string> = {
  GRABFOOD: 'grabfood',
  SHOPEEFOOD: 'shopeefood',
  GOFOOD: 'gofood',
};

/** Kredensial per cabang (migrasi 065). Gagal baca = tabel belum ada -> pakai env. */
async function readBranchSecrets(admin: SupabaseClient, branchId: string) {
  const map = new Map<MerchantPlatform, { webhookSecret: string; clientSecret: string }>();
  if (!UUID_PATTERN.test(branchId)) return map;
  const { data, error } = await admin
    .from('merchant_integration_secrets')
    .select('platform,webhook_secret,client_secret')
    .eq('branch_id', branchId);
  if (error) return map;
  for (const row of data || []) {
    map.set(row.platform as MerchantPlatform, {
      webhookSecret: String(row.webhook_secret || ''),
      clientSecret: String(row.client_secret || ''),
    });
  }
  return map;
}

const secretHint = (secret: string) => (secret ? `••••${secret.slice(-4)}` : '');

/** HMAC-SHA256 hex atas body mentah, format yang diterima verifyMerchantWebhookSignature. */
export async function signMerchantWebhookBody(rawBody: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEquals(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Verifikasi HMAC-SHA256 signature untuk webhook GrabFood, ShopeeFood, dan GoBiz/GoFood.
 * Menerima format hex maupun base64 (dengan/tanpa prefix `sha256=`).
 */
export async function verifyMerchantWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): Promise<boolean> {
  const cleanSecret = String(secret || '').trim();
  const cleanHeader = String(signatureHeader || '')
    .trim()
    .replace(/^sha256=/i, '')
    .replace(/^hmac-sha256\s+/i, '');
  if (!cleanSecret || !cleanHeader) return false;

  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(cleanSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuffer = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(rawBody));
  const bytes = new Uint8Array(sigBuffer);
  const expectedHex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  let binary = '';
  bytes.forEach((b) => { binary += String.fromCharCode(b); });
  const expectedBase64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');

  return (
    constantTimeEquals(cleanHeader.toLowerCase(), expectedHex.toLowerCase())
    || constantTimeEquals(cleanHeader, expectedBase64)
  );
}

/**
 * Menurunkan UUID deterministik (format RFC-4122) untuk `orders.client_request_id`
 * dari `platform + branchId + externalOrderId` sehingga retry webhook dari server
 * Grab / Shopee / Gojek 100% idempoten di database.
 */
export async function deriveDeterministicOrderRequestId(
  platform: MerchantPlatform,
  branchId: string,
  externalOrderId: string,
): Promise<string> {
  const seed = `merchant-open-platform:${platform}:${branchId}:${externalOrderId}`;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  const bytes = new Uint8Array(digest).slice(0, 16);
  // Set RFC-4122 version 4 & variant bits so UUID_PATTERN validation passes everywhere
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function normalizePriceNumber(val: unknown, minorUnitDivisor = 1): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num / minorUnitDivisor);
}

/**
 * Menormalisasi payload webhook dari GrabFood Partner API, ShopeeFood Partner API,
 * atau GoFood/GoBiz API menjadi satu struktur kanonik `NormalizedMerchantWebhookOrder`.
 */
export function normalizeMerchantWebhookPayload(
  platform: MerchantPlatform,
  rawPayload: any,
): NormalizedMerchantWebhookOrder | null {
  if (!rawPayload || typeof rawPayload !== 'object') return null;

  // Ping / verification handshake dari portal developer
  if (rawPayload.event === 'PING' || rawPayload.type === 'webhook_verification' || rawPayload.ping === true) {
    return {
      platform,
      eventType: 'PING',
      idempotencyKey: `ping:${Date.now()}`,
      externalOrderId: 'PING',
      shortOrderCode: 'PING',
      customerName: 'Webhook Ping',
      items: [],
    };
  }

  if (platform === 'GRABFOOD') {
    const orderObj = rawPayload.order || rawPayload.data || rawPayload;
    const externalOrderId = String(orderObj.orderID || orderObj.orderId || orderObj.id || '').trim();
    if (!externalOrderId) return null;
    const stateUpper = String(orderObj.state || rawPayload.eventType || 'ACCEPTED').toUpperCase();
    const isCancel = stateUpper.includes('CANCEL') || stateUpper.includes('FAILED');
    // GrabFood Partner API biasanya mengirim harga dalam minor unit (sen: x100) bila flag minorUnit=true,
    // atau IDR penuh jika sudah dinormalisasi; deteksi otomatis lewat field currencyExponent / minorUnit.
    const divisor = Number(orderObj.currency?.exponent) === 2 || orderObj.minorUnit === true ? 100 : 1;
    const rawItems = Array.isArray(orderObj.items) ? orderObj.items : [];
    const items: NormalizedMerchantItem[] = rawItems.map((it: any) => ({
      externalItemId: String(it.id || it.itemID || it.sku || it.externalItemId || '').trim(),
      name: String(it.name || it.itemName || 'Menu GrabFood').trim(),
      quantity: Math.max(1, Math.floor(Number(it.quantity) || 1)),
      unitPrice: normalizePriceNumber(it.price ?? it.unitPrice ?? 0, divisor),
      notes: it.specifications || it.notes ? String(it.specifications || it.notes).slice(0, 240) : undefined,
      modifiers: Array.isArray(it.modifiers) && it.modifiers.length > 0
        ? [{
            groupName: 'PILIHAN GRAB',
            options: it.modifiers.map((m: any) => String(m.name || m.optionName || m).trim()).filter(Boolean),
          }]
        : undefined,
    }));

    const shortCode = String(orderObj.shortOrderNumber || orderObj.shortCode || externalOrderId.slice(-6)).trim();
    return {
      platform: 'GRABFOOD',
      eventType: isCancel ? 'ORDER_CANCELLED' : 'ORDER_CREATED',
      idempotencyKey: String(rawPayload.eventID || rawPayload.requestID || `grab:${externalOrderId}:${stateUpper}`),
      externalStoreId: String(orderObj.merchantID || orderObj.storeId || rawPayload.merchantID || '').trim() || undefined,
      externalOrderId,
      shortOrderCode: shortCode,
      pinCode: orderObj.cutlery !== undefined ? shortCode : (orderObj.pinCode || shortCode),
      customerName: String(orderObj.receiver?.name || orderObj.customerName || 'Pelanggan GrabFood').trim(),
      customerNotes: orderObj.orderNote || orderObj.notes ? String(orderObj.orderNote || orderObj.notes).slice(0, 400) : undefined,
      driverName: orderObj.driver?.name ? String(orderObj.driver.name).trim() : undefined,
      driverPlate: orderObj.driver?.licencePlate ? String(orderObj.driver.licencePlate).trim() : undefined,
      items,
      grossAmount: orderObj.price?.subtotal !== undefined
        ? normalizePriceNumber(orderObj.price.subtotal, divisor)
        : (orderObj.grossAmount ? normalizePriceNumber(orderObj.grossAmount, divisor) : undefined),
      commissionAmount: orderObj.price?.commission !== undefined
        ? normalizePriceNumber(orderObj.price.commission, divisor)
        : undefined,
      netPayoutAmount: orderObj.price?.merchantNet !== undefined
        ? normalizePriceNumber(orderObj.price.merchantNet, divisor)
        : undefined,
    };
  }

  if (platform === 'SHOPEEFOOD') {
    const data = rawPayload.data || rawPayload.order || rawPayload;
    const externalOrderId = String(data.order_id || data.orderId || data.id || '').trim();
    if (!externalOrderId) return null;
    const statusUpper = String(data.order_status || rawPayload.event || 'NEW').toUpperCase();
    const isCancel = statusUpper.includes('CANCEL');
    const rawItems = Array.isArray(data.items) ? data.items : (Array.isArray(data.dishes) ? data.dishes : []);
    const items: NormalizedMerchantItem[] = rawItems.map((it: any) => ({
      externalItemId: String(it.dish_id || it.item_id || it.sku || it.externalItemId || '').trim(),
      name: String(it.dish_name || it.name || 'Menu ShopeeFood').trim(),
      quantity: Math.max(1, Math.floor(Number(it.quantity || it.qty) || 1)),
      unitPrice: normalizePriceNumber(it.price ?? it.original_price ?? 0),
      notes: it.note || it.notes ? String(it.note || it.notes).slice(0, 240) : undefined,
      modifiers: Array.isArray(it.options) && it.options.length > 0
        ? [{
            groupName: 'PILIHAN SHOPEE',
            options: it.options.map((o: any) => String(o.option_name || o.name || o).trim()).filter(Boolean),
          }]
        : undefined,
    }));
    const shortCode = String(data.pick_up_code || data.serial_number || data.shortCode || externalOrderId.slice(-5)).trim();
    return {
      platform: 'SHOPEEFOOD',
      eventType: isCancel ? 'ORDER_CANCELLED' : 'ORDER_CREATED',
      idempotencyKey: String(rawPayload.msg_id || rawPayload.event_id || `shopee:${externalOrderId}:${statusUpper}`),
      externalStoreId: String(data.store_id || data.restaurant_id || data.partner_restaurant_id || '').trim() || undefined,
      externalOrderId,
      shortOrderCode: shortCode,
      pinCode: String(data.pick_up_code || shortCode),
      customerName: String(data.customer_name || data.buyer?.name || 'Pelanggan ShopeeFood').trim(),
      customerNotes: data.remark || data.notes ? String(data.remark || data.notes).slice(0, 400) : undefined,
      driverName: data.driver?.name || data.driver_name ? String(data.driver?.name || data.driver_name).trim() : undefined,
      driverPlate: data.driver?.plate || data.driver_plate ? String(data.driver?.plate || data.driver_plate).trim() : undefined,
      items,
      grossAmount: data.total_dish_price !== undefined ? normalizePriceNumber(data.total_dish_price) : (data.grossAmount ? normalizePriceNumber(data.grossAmount) : undefined),
      commissionAmount: data.commission_fee !== undefined ? normalizePriceNumber(data.commission_fee) : undefined,
      netPayoutAmount: data.merchant_income !== undefined ? normalizePriceNumber(data.merchant_income) : undefined,
    };
  }

  // GOFOOD / GOBIZ
  const goData = rawPayload.data?.order || rawPayload.order || rawPayload.data || rawPayload;
  const externalOrderId = String(goData.order_number || goData.id || goData.orderId || '').trim();
  if (!externalOrderId) return null;
  const statusUpper = String(rawPayload.event_name || goData.status || 'ORDER_CREATED').toUpperCase();
  const isCancel = statusUpper.includes('CANCEL');
  const rawItems = Array.isArray(goData.items) ? goData.items : (Array.isArray(goData.cart?.items) ? goData.cart.items : []);
  const items: NormalizedMerchantItem[] = rawItems.map((it: any) => ({
    externalItemId: String(it.external_id || it.item_id || it.id || it.sku || '').trim(),
    name: String(it.name || it.item_name || 'Menu GoFood').trim(),
    quantity: Math.max(1, Math.floor(Number(it.quantity || it.qty) || 1)),
    unitPrice: normalizePriceNumber(it.unit_price ?? it.price ?? 0),
    notes: it.notes ? String(it.notes).slice(0, 240) : undefined,
    modifiers: Array.isArray(it.variants) && it.variants.length > 0
      ? [{
          groupName: 'PILIHAN GOFOOD',
          options: it.variants.map((v: any) => String(v.name || v).trim()).filter(Boolean),
        }]
      : undefined,
  }));
  const shortCode = String(goData.pin || goData.short_code || goData.shortCode || externalOrderId.slice(-5)).trim();
  return {
    platform: 'GOFOOD',
    eventType: isCancel ? 'ORDER_CANCELLED' : 'ORDER_CREATED',
    idempotencyKey: String(rawPayload.event_id || rawPayload.id || `gofood:${externalOrderId}:${statusUpper}`),
    externalStoreId: String(goData.outlet_id || goData.merchant_id || rawPayload.outlet_id || '').trim() || undefined,
    externalOrderId,
    shortOrderCode: shortCode,
    pinCode: String(goData.pin || shortCode),
    customerName: String(goData.customer?.name || goData.customer_name || 'Pelanggan GoFood').trim(),
    customerNotes: goData.notes ? String(goData.notes).slice(0, 400) : undefined,
    driverName: goData.driver?.name ? String(goData.driver.name).trim() : undefined,
    driverPlate: goData.driver?.vehicle_number || goData.driver?.plate ? String(goData.driver.vehicle_number || goData.driver.plate).trim() : undefined,
    items,
    grossAmount: goData.total_amount !== undefined ? normalizePriceNumber(goData.total_amount) : (goData.grossAmount ? normalizePriceNumber(goData.grossAmount) : undefined),
    commissionAmount: goData.commission_amount !== undefined ? normalizePriceNumber(goData.commission_amount) : undefined,
    netPayoutAmount: goData.net_amount !== undefined ? normalizePriceNumber(goData.net_amount) : undefined,
  };
}

const normalizeNameKey = (name: string) =>
  String(name || '').trim().toLocaleLowerCase('id-ID').replace(/\s+/g, ' ');

/**
 * Meng-ingest order yang sudah ternormalisasi ke dalam mesin transaksi POS-PRO:
 *  - Idempoten penuh lewat `client_request_id` deterministik
 *  - Memetakan SKU platform ke `menu_items` cabang (fallback nama menu)
 *  - Memotong stok bahan resep & kemasan TAKE_AWAY secara otomatis
 *  - Memicu trigger Realtime `branch:<id>:orders` sehingga langsung muncul
 *    di Kasir & Kitchen Monitor (KDS) + alarm suara + auto-print dapur!
 */
export async function ingestNormalizedMerchantOrder(
  admin: SupabaseClient,
  normalized: NormalizedMerchantWebhookOrder,
  options: {
    explicitBranchId?: string;
    signatureVerified: boolean;
    rawPayload: unknown;
    isSimulation?: boolean;
    /** Cabang pemilik secret yang memverifikasi tanda tangan (secret per cabang). */
    verifiedBranchId?: string;
  },
): Promise<{ status: number; data: Record<string, unknown> }> {
  if (normalized.eventType === 'PING') {
    return { status: 200, data: { ok: true, event: 'PONG', platform: normalized.platform } };
  }

  // 1. Tentukan cabang tujuan dari externalStoreId atau explicitBranchId
  let branchId = options.explicitBranchId && UUID_PATTERN.test(options.explicitBranchId)
    ? options.explicitBranchId
    : '';
  let feePercent = 20;

  if (normalized.externalStoreId) {
    const { data: integration } = await admin
      .from('merchant_integrations')
      .select('branch_id,is_enabled,platform_fee_percent')
      .eq('platform', normalized.platform)
      .eq('external_store_id', normalized.externalStoreId)
      .maybeSingle();
    if (integration?.branch_id) {
      if (!options.isSimulation && integration.is_enabled === false) {
        return { status: 202, data: { ignored: true, reason: 'Integrasi platform sedang dinonaktifkan untuk outlet ini' } };
      }
      branchId = String(integration.branch_id);
      if (Number.isFinite(Number(integration.platform_fee_percent))) {
        feePercent = Number(integration.platform_fee_percent);
      }
    }
  } else if (branchId) {
    const { data: integration } = await admin
      .from('merchant_integrations')
      .select('platform_fee_percent')
      .eq('branch_id', branchId)
      .eq('platform', normalized.platform)
      .maybeSingle();
    if (integration && Number.isFinite(Number(integration.platform_fee_percent))) {
      feePercent = Number(integration.platform_fee_percent);
    }
  }

  // Secret cabang A tidak boleh dipakai menembak order ke cabang B lewat Store ID.
  if (options.verifiedBranchId && branchId !== options.verifiedBranchId) {
    return { status: 403, data: { error: 'Store ID pada payload terdaftar untuk cabang lain' } };
  }

  if (!UUID_PATTERN.test(branchId)) {
    return { status: 404, data: { error: `Store ID ${normalized.externalStoreId || '(kosong)'} belum dipetakan ke cabang POS-PRO` } };
  }

  const { data: branch } = await admin
    .from('branches')
    .select('id,tenant_id,is_active')
    .eq('id', branchId)
    .maybeSingle();
  if (!branch?.is_active) {
    return { status: 403, data: { error: 'Cabang tujuan sedang tidak aktif' } };
  }

  const clientRequestId = await deriveDeterministicOrderRequestId(
    normalized.platform,
    branchId,
    normalized.externalOrderId,
  );

  // 2. Bila event adalah pembatalan dari platform (driver/customer cancel)
  if (normalized.eventType === 'ORDER_CANCELLED') {
    const { data: existing } = await admin
      .from('orders')
      .select('id,status')
      .eq('tenant_id', branch.tenant_id)
      .eq('branch_id', branchId)
      .eq('client_request_id', clientRequestId)
      .maybeSingle();

    if (existing?.id && existing.status !== 'CANCELLED') {
      const { error: voidError } = await admin.rpc('void_order', {
        p_order_id: existing.id,
        p_branch_id: branchId,
        p_reason: `Dibatalkan dari ${normalized.platform} (${normalized.externalOrderId})`,
        p_actor_user_id: null,
        p_request_id: null,
      });
      // Jawaban gagal membuat platform mengirim ulang pembatalannya.
      if (voidError) return { status: 500, data: { error: 'Pembatalan pesanan merchant gagal diproses' } };
    }
    return { status: 200, data: { ok: true, cancelledOrderId: existing?.id || null } };
  }

  if (!normalized.items.length) {
    return { status: 400, data: { error: 'Payload pesanan merchant tidak memiliki daftar item' } };
  }

  // 3. Cek idempotensi cepat sebelum memproses item
  const { data: existingOrder } = await admin
    .from('orders')
    .select('id,order_number')
    .eq('tenant_id', branch.tenant_id)
    .eq('branch_id', branchId)
    .eq('client_request_id', clientRequestId)
    .maybeSingle();

  if (existingOrder?.id) {
    return {
      status: 200,
      data: {
        ok: true,
        idempotent: true,
        orderId: existingOrder.id,
        orderNumber: existingOrder.order_number,
      },
    };
  }

  // 4. Muat katalog cabang, pemetaan SKU platform, dan shift aktif kasir
  const [{ data: branchMenus }, { data: mappings }, { data: activeShift }] = await Promise.all([
    admin.from('menu_items').select('id,name,category,price').eq('branch_id', branchId),
    admin.from('merchant_menu_mappings').select('menu_item_id,external_item_id,platform_price').eq('branch_id', branchId).eq('platform', normalized.platform).eq('is_active', true),
    admin.from('cashier_shifts').select('id').eq('branch_id', branchId).in('status', ['OPEN', 'HANDOVER']).order('opened_at', { ascending: false }).limit(1).maybeSingle(),
  ]);

  const menuById = new Map((branchMenus || []).map((m: any) => [String(m.id), m]));
  const menuByName = new Map((branchMenus || []).map((m: any) => [normalizeNameKey(m.name), m]));
  const mappingBySku = new Map((mappings || []).map((m: any) => [String(m.external_item_id).trim().toLowerCase(), m]));

  const checkoutItems = normalized.items.map((item) => {
    const skuKey = String(item.externalItemId || '').trim().toLowerCase();
    const mapped = skuKey ? mappingBySku.get(skuKey) : undefined;
    const matchedMenu = (mapped ? menuById.get(String(mapped.menu_item_id)) : undefined)
      || (UUID_PATTERN.test(item.externalItemId) ? menuById.get(item.externalItemId) : undefined)
      || menuByName.get(normalizeNameKey(item.name));

    const effectiveUnitPrice = item.unitPrice > 0
      ? item.unitPrice
      : (mapped?.platform_price != null ? Number(mapped.platform_price) : Number(matchedMenu?.price || 0));

    return {
      menu_item_id: matchedMenu?.id || null,
      item_name: String(matchedMenu?.name || item.name || 'Item Merchant').slice(0, 100),
      quantity: Math.max(1, Math.min(99, item.quantity)),
      unit_price: effectiveUnitPrice,
      total_price: effectiveUnitPrice * Math.max(1, Math.min(99, item.quantity)),
      modifiers: item.modifiers || [],
      notes: item.notes || null,
    };
  });

  const subtotal = checkoutItems.reduce((sum, item) => sum + item.total_price, 0);
  const grossTotal = normalized.grossAmount && normalized.grossAmount > 0 ? normalized.grossAmount : subtotal;
  const commissionAmount = normalized.commissionAmount ?? Math.round((grossTotal * feePercent) / 100);
  const netPayoutAmount = normalized.netPayoutAmount ?? Math.max(0, grossTotal - commissionAmount);
  const prefix = normalized.platform === 'GRABFOOD' ? 'GF' : normalized.platform === 'SHOPEEFOOD' ? 'SF' : 'GO';
  const orderNumber = `${prefix}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
  const shiftId = activeShift?.id ? String(activeShift.id) : null;

  const orderPayload = {
    order_id: null,
    tenant_id: branch.tenant_id,
    branch_id: branchId,
    table_id: null,
    table_number: null,
    cashier_user_id: null,
    client_request_id: clientRequestId,
    order_number: orderNumber,
    source: 'MERCHANT_API',
    order_type: 'TAKE_AWAY',
    status: 'NEW',
    payment_status: 'PAID',
    customer_name: `${normalized.customerName} (${prefix} #${normalized.shortOrderCode})`.slice(0, 100),
    subtotal_amount: subtotal,
    discount_amount: 0,
    tax_amount: 0,
    total_amount: grossTotal,
    notes: JSON.stringify({
      cashierName: options.isSimulation ? `${normalized.platform} Sandbox` : `${normalized.platform} API`,
      shiftId: shiftId || '',
      paymentMethod: normalized.platform,
      merchantChannel: normalized.platform,
      merchantOrderCode: normalized.shortOrderCode,
      merchantPinCode: normalized.pinCode || normalized.shortOrderCode,
      externalOrderId: normalized.externalOrderId,
      driverName: normalized.driverName,
      driverPlate: normalized.driverPlate,
      merchantGrossTotal: grossTotal,
      platformGrossAmount: grossTotal,
      platformCommissionAmount: commissionAmount,
      platformNetPayout: netPayoutAmount,
      cashPaid: grossTotal,
      change: 0,
      tableNumber: null,
      customerNotes: normalized.customerNotes,
      discountType: 'NONE',
      condimentsEnabled: true,
    }),
    payment_method: 'TRANSFER',
    paid_amount: grossTotal,
    change_amount: 0,
    shift_id: shiftId,
    cashier_name: options.isSimulation ? `${normalized.platform} Sandbox` : `${normalized.platform} API`,
  };

  const paymentPayload = grossTotal > 0
    ? {
        method: 'TRANSFER',
        amount: grossTotal,
        paid_amount: grossTotal,
        processed_by: null,
      }
    : null;

  const { data: checkout, error: checkoutError } = await admin.rpc('checkout_order', {
    p_order: orderPayload,
    p_items: checkoutItems,
    p_payment: paymentPayload,
  });

  const savedOrderId = (checkout as any)?.order_id as string | undefined;
  if (checkoutError || !savedOrderId) {
    await recordWebhookAudit(admin, {
      tenantId: branch.tenant_id,
      branchId,
      platform: normalized.platform,
      idempotencyKey: normalized.idempotencyKey,
      eventType: options.isSimulation ? 'SIMULATION' : normalized.eventType,
      externalOrderId: normalized.externalOrderId,
      orderId: null,
      signatureVerified: options.signatureVerified,
      status: 'FAILED',
      errorMessage: checkoutError?.message || 'checkout_order gagal',
      rawPayload: options.rawPayload,
    });
    return { status: 500, data: { error: checkoutError?.message || 'Pesanan merchant gagal disimpan' } };
  }

  // Atribusikan paid_shift_id & created_shift_id ke shift aktif agar Z-Report & rekonsiliasi shift akurat
  if (shiftId) {
    await admin
      .from('orders')
      .update({ paid_shift_id: shiftId, created_shift_id: shiftId })
      .eq('id', savedOrderId)
      .eq('branch_id', branchId);
    await admin
      .from('payments')
      .update({ shift_id: shiftId })
      .eq('order_id', savedOrderId)
      .eq('branch_id', branchId);
  }

  await Promise.allSettled([
    recordWebhookAudit(admin, {
      tenantId: branch.tenant_id,
      branchId,
      platform: normalized.platform,
      idempotencyKey: normalized.idempotencyKey,
      eventType: options.isSimulation ? 'SIMULATION' : normalized.eventType,
      externalOrderId: normalized.externalOrderId,
      orderId: savedOrderId,
      signatureVerified: options.signatureVerified,
      status: 'PROCESSED',
      errorMessage: null,
      rawPayload: options.rawPayload,
    }),
    admin
      .from('merchant_integrations')
      .update({ last_webhook_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() })
      .eq('branch_id', branchId)
      .eq('platform', normalized.platform),
  ]);

  return {
    status: 201,
    data: {
      ok: true,
      orderId: savedOrderId,
      orderNumber,
      platform: normalized.platform,
      shortOrderCode: normalized.shortOrderCode,
      grossTotal,
      commissionAmount,
      netPayoutAmount,
    },
  };
}

async function recordWebhookAudit(
  admin: SupabaseClient,
  params: {
    tenantId: string;
    branchId: string;
    platform: MerchantPlatform;
    idempotencyKey: string;
    eventType: string;
    externalOrderId: string;
    orderId: string | null;
    signatureVerified: boolean;
    status: 'PROCESSED' | 'FAILED' | 'DUPLICATE' | 'IGNORED';
    errorMessage: string | null;
    rawPayload: unknown;
  },
) {
  try {
    await admin.from('merchant_webhook_events').upsert(
      {
        tenant_id: params.tenantId,
        branch_id: params.branchId,
        platform: params.platform,
        idempotency_key: params.idempotencyKey.slice(0, 180),
        event_type: params.eventType,
        external_order_id: params.externalOrderId,
        order_id: params.orderId,
        signature_verified: params.signatureVerified,
        processing_status: params.status,
        error_message: params.errorMessage,
        raw_payload: (params.rawPayload && typeof params.rawPayload === 'object') ? params.rawPayload : {},
        processed_at: new Date().toISOString(),
      },
      { onConflict: 'platform,idempotency_key' },
    );
  } catch {
    // Abaikan bila tabel migrasi 061 belum dijalankan pada environment lama
  }
}

/**
 * Handler endpoint publik `/api/webhooks/merchants/:platform`
 */
export async function handleIncomingMerchantWebhook(
  platformParam: string,
  rawBody: string,
  headers: Record<string, string | undefined>,
  queryBranchId: string | undefined,
  admin: SupabaseClient,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const platform = resolveMerchantPlatform(platformParam);
  if (!platform) {
    return { status: 400, data: { error: 'Platform merchant tidak dikenal. Gunakan grabfood, shopeefood, atau gofood.' } };
  }

  const envStatus = getPlatformEnvStatus(platform);
  const scopedBranchId = queryBranchId && UUID_PATTERN.test(queryBranchId) ? queryBranchId : '';
  const branchSecret = scopedBranchId
    ? (await readBranchSecrets(admin, scopedBranchId)).get(platform)?.webhookSecret || ''
    : '';
  const webhookSecret = branchSecret || envStatus.webhookSecret;
  if (!webhookSecret) {
    return {
      status: 503,
      data: {
        error: `Webhook secret untuk ${platform} belum dikonfigurasi di server environment. Gunakan fitur Simulator di Settings POS-PRO selama akun API belum dibuat.`,
      },
    };
  }

  const signature =
    headers['x-grab-signature']
    || headers['x-shopee-signature']
    || headers['x-go-signature']
    || headers['x-gobiz-signature']
    || headers['x-webhook-signature']
    || headers['authorization']
    || '';

  const verified = await verifyMerchantWebhookSignature(rawBody, signature, webhookSecret);
  if (!verified) {
    return { status: 401, data: { error: 'Tanda tangan HMAC webhook tidak valid' } };
  }

  let parsed: unknown = null;
  try {
    parsed = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return { status: 400, data: { error: 'Body JSON webhook tidak valid' } };
  }

  const normalized = normalizeMerchantWebhookPayload(platform, parsed);
  if (!normalized) {
    return { status: 400, data: { error: 'Struktur payload webhook tidak dikenali' } };
  }

  return ingestNormalizedMerchantOrder(admin, normalized, {
    explicitBranchId: queryBranchId,
    signatureVerified: true,
    rawPayload: parsed,
    isSimulation: false,
    verifiedBranchId: branchSecret ? scopedBranchId : undefined,
  });
}

function defaultIntegrationSummary(platform: MerchantPlatform): MerchantIntegrationSummary {
  const env = getPlatformEnvStatus(platform);
  const defaultFees: Record<MerchantPlatform, number> = {
    GRABFOOD: 20,
    SHOPEEFOOD: 20,
    GOFOOD: 20,
  };
  return {
    platform,
    externalStoreId: '',
    clientId: '',
    isEnabled: false,
    connectionStatus: env.webhookSecret || env.oauthReady ? 'SANDBOX_READY' : 'NOT_CONFIGURED',
    autoAcceptOrders: true,
    syncStockEnabled: true,
    syncKitchenReady: true,
    storeOnlineStatus: 'OPEN',
    platformFeePercent: defaultFees[platform],
    markupPercent: 20,
    webhookSecretConfigured: Boolean(env.webhookSecret),
    oauthCredentialsConfigured: env.oauthReady,
    lastWebhookAt: null,
    lastError: null,
  };
}

/**
 * Handler manajemen & simulator Open Platform untuk Owner / Manager (`/api/merchant-integrations`)
 */
export async function handleMerchantIntegrationRequest(
  method: string,
  payload: Record<string, any>,
  accessToken: string,
  admin: SupabaseClient,
  publicOrigin = 'https://pos.ggsupply.id',
): Promise<{ status: number; data: unknown }> {
  const branchId = String(payload.branchId || '');
  if (!UUID_PATTERN.test(branchId)) {
    return { status: 400, data: { error: 'ID cabang tidak valid' } };
  }

  const actor = await resolveBranchActor(
    admin,
    accessToken,
    branchId,
    method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
  );
  if (!actor) return { status: 401, data: { error: 'Sesi telah berakhir' } };
  if (!MANAGEMENT_ROLES.has(actor.role)) {
    return { status: 403, data: { error: 'Hanya Owner, Manager, atau Admin yang dapat mengelola integrasi Open Platform' } };
  }

  const { data: branch } = await admin
    .from('branches')
    .select('id,tenant_id,name,code,is_active')
    .eq('id', branchId)
    .maybeSingle();
  if (!branch?.is_active || branch.tenant_id !== actor.tenantId) {
    return { status: 403, data: { error: 'Cabang tidak aktif atau di luar akses tenant' } };
  }

  if (method === 'GET') {
    const [intRes, mapRes, evtRes] = await Promise.all([
      admin.from('merchant_integrations').select('*').eq('branch_id', branchId),
      admin.from('merchant_menu_mappings').select('id,platform,menu_item_id,external_item_id,external_item_name,platform_price,is_active').eq('branch_id', branchId),
      admin.from('merchant_webhook_events').select('id,platform,event_type,external_order_id,order_id,signature_verified,processing_status,error_message,received_at').eq('branch_id', branchId).order('received_at', { ascending: false }).limit(15),
    ]);

    const schemaReady = (intRes.error as any)?.code !== '42P01';
    const byPlatform = new Map<string, any>((intRes.data || []).map((row: any) => [row.platform, row]));

    let integrations: MerchantIntegrationSummary[] = PLATFORMS.map((platform) => {
      const base = defaultIntegrationSummary(platform);
      const row = byPlatform.get(platform);
      if (!row) return base;
      const computedStatus = !row.is_enabled
        ? (row.external_store_id ? 'PAUSED' : base.connectionStatus)
        : (base.webhookSecretConfigured && base.oauthCredentialsConfigured ? 'CONNECTED' : 'SANDBOX_READY');
      return {
        ...base,
        externalStoreId: row.external_store_id || '',
        clientId: row.client_id || '',
        isEnabled: Boolean(row.is_enabled),
        connectionStatus: row.last_error ? 'ERROR' : computedStatus,
        autoAcceptOrders: row.auto_accept_orders !== false,
        syncStockEnabled: row.sync_stock_enabled !== false,
        syncKitchenReady: row.sync_kitchen_ready !== false,
        storeOnlineStatus: row.store_online_status || 'OPEN',
        platformFeePercent: Number(row.platform_fee_percent ?? 20),
        markupPercent: Number(row.markup_percent ?? 20),
        lastWebhookAt: row.last_webhook_at || null,
        lastError: row.last_error || null,
      };
    });

    const branchSecrets = await readBranchSecrets(admin, branchId);
    integrations = integrations.map((item) => {
      const stored = branchSecrets.get(item.platform);
      const env = getPlatformEnvStatus(item.platform);
      const ws = stored?.webhookSecret || '';
      const source: 'BRANCH' | 'ENV' | 'NONE' = ws ? 'BRANCH' : env.webhookSecret ? 'ENV' : 'NONE';
      const oauth = Boolean(item.clientId && stored?.clientSecret) || env.oauthReady;
      const connectionStatus = item.isEnabled && item.connectionStatus !== 'ERROR'
        ? (source !== 'NONE' && oauth ? 'CONNECTED' : 'SANDBOX_READY')
        : item.connectionStatus;
      return {
        ...item,
        connectionStatus,
        webhookSecretConfigured: source !== 'NONE',
        webhookSecretSource: source,
        webhookSecretHint: secretHint(ws),
        clientSecretConfigured: Boolean(stored?.clientSecret),
        oauthCredentialsConfigured: oauth,
      };
    });

    // Partner wajib HTTPS; di balik Traefik req.protocol terbaca http.
    const cleanOrigin = String(publicOrigin || 'https://pos.ggsupply.id').replace(/\/+$/, '').replace(/^http:\/\/(?!localhost|127\.0\.0\.1)/, 'https://');
    const webhookUrls: Record<MerchantPlatform, string> = {
      GRABFOOD: `${cleanOrigin}/api/webhooks/merchants/grabfood?branchId=${branchId}`,
      SHOPEEFOOD: `${cleanOrigin}/api/webhooks/merchants/shopeefood?branchId=${branchId}`,
      GOFOOD: `${cleanOrigin}/api/webhooks/merchants/gofood?branchId=${branchId}`,
    };

    return {
      status: 200,
      data: {
        schemaReady,
        branchId,
        webhookUrls,
        integrations,
        mappings: (mapRes.data || []).map((m: any) => ({
          id: m.id,
          platform: m.platform,
          menuItemId: m.menu_item_id,
          externalItemId: m.external_item_id,
          externalItemName: m.external_item_name || '',
          platformPrice: m.platform_price != null ? Number(m.platform_price) : null,
          isActive: m.is_active !== false,
        })),
        recentEvents: (evtRes.data || []).map((e: any) => ({
          id: e.id,
          platform: e.platform,
          eventType: e.event_type,
          externalOrderId: e.external_order_id || '',
          orderId: e.order_id || null,
          signatureVerified: Boolean(e.signature_verified),
          processingStatus: e.processing_status,
          errorMessage: e.error_message || null,
          receivedAt: e.received_at,
        })),
      },
    };
  }

  if (method !== 'POST') {
    return { status: 405, data: { error: 'Method not allowed' } };
  }

  const action = String(payload.action || '').toUpperCase();
  const platform = resolveMerchantPlatform(payload.platform);
  if (!platform) {
    return { status: 400, data: { error: 'Pilih platform yang valid (GRABFOOD, SHOPEEFOOD, atau GOFOOD)' } };
  }

  if (action === 'GENERATE_WEBHOOK_SECRET' || action === 'SAVE_SECRETS' || action === 'CLEAR_WEBHOOK_SECRET') {
    const current = (await readBranchSecrets(admin, branchId)).get(platform) || { webhookSecret: '', clientSecret: '' };
    let webhookSecret = current.webhookSecret;
    let clientSecret = current.clientSecret;
    let revealedSecret: string | null = null;

    if (action === 'GENERATE_WEBHOOK_SECRET') {
      const bytes = new Uint8Array(32);
      globalThis.crypto.getRandomValues(bytes);
      webhookSecret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      revealedSecret = webhookSecret; // ditampilkan SEKALI untuk ditempel ke portal partner
    } else if (action === 'CLEAR_WEBHOOK_SECRET') {
      webhookSecret = '';
    } else {
      const ws = String(payload.webhookSecret ?? '').trim();
      const cs = String(payload.clientSecret ?? '').trim();
      if (!ws && !cs) return { status: 400, data: { error: 'Isi webhook secret atau client secret terlebih dahulu' } };
      if (ws && (ws.length < 16 || ws.length > 512)) return { status: 400, data: { error: 'Webhook secret harus 16–512 karakter' } };
      if (cs.length > 512) return { status: 400, data: { error: 'Client secret terlalu panjang' } };
      if (ws) webhookSecret = ws;
      if (cs) clientSecret = cs;
    }

    const { error } = await admin.from('merchant_integration_secrets').upsert(
      {
        branch_id: branchId,
        platform,
        webhook_secret: webhookSecret || null,
        client_secret: clientSecret || null,
        updated_by: actor.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'branch_id,platform' },
    );
    if (error) {
      if ((error as any).code === '42P01') {
        return { status: 503, data: { error: 'Tabel kredensial belum dibuat. Jalankan migrasi 202612100065_merchant_integration_secrets.sql.' } };
      }
      return { status: 500, data: { error: `Gagal menyimpan kredensial ${platform}` } };
    }
    return {
      status: 200,
      data: {
        ok: true,
        webhookSecret: revealedSecret,
        webhookSecretHint: secretHint(webhookSecret),
        clientSecretConfigured: Boolean(clientSecret),
      },
    };
  }

  if (action === 'TEST_WEBHOOK') {
    // Uji ujung-ke-ujung: kirim PING bertanda tangan ke URL publik webhook,
    // melewati Traefik/HTTPS persis seperti server partner. PING tidak membuat order.
    const secret = (await readBranchSecrets(admin, branchId)).get(platform)?.webhookSecret
      || getPlatformEnvStatus(platform).webhookSecret;
    if (!secret) return { status: 400, data: { error: 'Buat atau isi webhook secret terlebih dahulu' } };

    const origin = String(publicOrigin || 'https://pos.ggsupply.id')
      .replace(/\/+$/, '')
      .replace(/^http:\/\/(?!localhost|127\.0\.0\.1)/, 'https://');
    const url = `${origin}/api/webhooks/merchants/${PLATFORM_SLUG[platform]}?branchId=${branchId}`;
    const body = JSON.stringify({ event: 'PING', test: true, sentAt: new Date().toISOString() });
    const signature = await signMerchantWebhookBody(body, secret);
    const startedAt = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-signature': `sha256=${signature}` },
        body,
        signal: AbortSignal.timeout(8000),
      });
      const response = await res.json().catch(() => ({}));
      return {
        status: 200,
        data: { ok: res.ok && (response as any)?.event === 'PONG', httpStatus: res.status, latencyMs: Date.now() - startedAt, url, response },
      };
    } catch (error) {
      return {
        status: 200,
        data: { ok: false, httpStatus: 0, latencyMs: Date.now() - startedAt, url, error: error instanceof Error ? error.message : 'Webhook tidak dapat dijangkau' },
      };
    }
  }

  if (action === 'SAVE_INTEGRATION') {
    const externalStoreId = String(payload.externalStoreId || '').trim().slice(0, 120) || null;
    const clientId = String(payload.clientId || '').trim().slice(0, 120) || null;
    const isEnabled = Boolean(payload.isEnabled);
    const autoAcceptOrders = payload.autoAcceptOrders !== false;
    const syncStockEnabled = payload.syncStockEnabled !== false;
    const syncKitchenReady = payload.syncKitchenReady !== false;
    const storeOnlineStatus = ['OPEN', 'BUSY', 'CLOSED'].includes(String(payload.storeOnlineStatus))
      ? String(payload.storeOnlineStatus)
      : 'OPEN';
    const platformFeePercent = Math.max(0, Math.min(100, Number(payload.platformFeePercent ?? 20)));
    const markupPercent = Math.max(0, Math.min(200, Number(payload.markupPercent ?? 20)));
    const env = getPlatformEnvStatus(platform);
    const connectionStatus = !isEnabled
      ? (externalStoreId ? 'PAUSED' : 'NOT_CONFIGURED')
      : (env.webhookSecret && env.oauthReady ? 'CONNECTED' : 'SANDBOX_READY');

    const { error } = await admin.from('merchant_integrations').upsert(
      {
        tenant_id: branch.tenant_id,
        branch_id: branchId,
        platform,
        external_store_id: externalStoreId,
        client_id: clientId,
        is_enabled: isEnabled,
        connection_status: connectionStatus,
        auto_accept_orders: autoAcceptOrders,
        sync_stock_enabled: syncStockEnabled,
        sync_kitchen_ready: syncKitchenReady,
        store_online_status: storeOnlineStatus,
        platform_fee_percent: platformFeePercent,
        markup_percent: markupPercent,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'branch_id,platform' },
    );

    if (error) {
      if ((error as any).code === '42P01') {
        return { status: 503, data: { error: 'Tabel integrasi belum dibuat. Jalankan migrasi 202612090061_open_platform_merchant_api.sql terlebih dahulu.' } };
      }
      return { status: 500, data: { error: `Gagal menyimpan konfigurasi ${platform}: ${error.message}` } };
    }
    return { status: 200, data: { ok: true } };
  }

  if (action === 'AUTO_MAP_MENUS') {
    const markupPercent = Math.max(0, Math.min(200, Number(payload.markupPercent ?? 20)));
    const rounding = [100, 500, 1000].includes(Number(payload.rounding)) ? Number(payload.rounding) : 500;
    const { data: menus, error: menuErr } = await admin
      .from('menu_items')
      .select('id,name,price')
      .eq('branch_id', branchId);
    if (menuErr) return { status: 500, data: { error: 'Gagal membaca menu cabang' } };

    const prefix = platform === 'GRABFOOD' ? 'GF' : platform === 'SHOPEEFOOD' ? 'SF' : 'GO';
    const rows = (menus || [])
      .filter((m: any) => !/^(menu tambahan )?lain(ya|nya)$/i.test(String(m.name || '').trim()))
      .map((m: any, idx: number) => {
        const rawMarkup = Number(m.price || 0) * (1 + markupPercent / 100);
        const roundedPrice = Math.ceil(rawMarkup / rounding) * rounding;
        const slug = String(m.name || `ITEM${idx + 1}`)
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 24);
        return {
          tenant_id: branch.tenant_id,
          branch_id: branchId,
          platform,
          menu_item_id: m.id,
          external_item_id: `${prefix}-${slug}-${String(m.id).slice(0, 4).toUpperCase()}`,
          external_item_name: m.name,
          platform_price: roundedPrice,
          is_active: true,
          updated_at: new Date().toISOString(),
        };
      });

    if (rows.length > 0) {
      const { error } = await admin
        .from('merchant_menu_mappings')
        .upsert(rows, { onConflict: 'branch_id,platform,menu_item_id' });
      if (error) {
        if ((error as any).code === '42P01') {
          return { status: 503, data: { error: 'Jalankan migrasi 202612090061_open_platform_merchant_api.sql terlebih dahulu.' } };
        }
        return { status: 500, data: { error: `Pemetaan otomatis gagal: ${error.message}` } };
      }
    }
    return { status: 200, data: { ok: true, mappedCount: rows.length } };
  }

  if (action === 'SAVE_MENU_MAPPING') {
    const menuItemId = String(payload.menuItemId || '');
    const externalItemId = String(payload.externalItemId || '').trim().slice(0, 100);
    if (!UUID_PATTERN.test(menuItemId) || !externalItemId) {
      return { status: 400, data: { error: 'Menu dan kode SKU eksternal wajib diisi' } };
    }
    const platformPrice = payload.platformPrice != null && Number(payload.platformPrice) >= 0
      ? Math.floor(Number(payload.platformPrice))
      : null;
    const { error } = await admin.from('merchant_menu_mappings').upsert(
      {
        tenant_id: branch.tenant_id,
        branch_id: branchId,
        platform,
        menu_item_id: menuItemId,
        external_item_id: externalItemId,
        external_item_name: payload.externalItemName ? String(payload.externalItemName).trim().slice(0, 120) : null,
        platform_price: platformPrice,
        is_active: payload.isActive !== false,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'branch_id,platform,menu_item_id' },
    );
    if (error) return { status: 500, data: { error: error.message } };
    return { status: 200, data: { ok: true } };
  }

  if (action === 'SIMULATE_ORDER') {
    // Uji penuh end-to-end tanpa memerlukan akun API Grab/Shopee/Gojek!
    const { data: menus } = await admin
      .from('menu_items')
      .select('id,name,price,is_available')
      .eq('branch_id', branchId)
      .eq('is_available', true)
      .limit(10);

    const eligible = (menus || []).filter(
      (m: any) => !/^(menu tambahan )?lain(ya|nya)$/i.test(String(m.name || '').trim()) && Number(m.price) > 0,
    );
    if (eligible.length === 0) {
      return { status: 400, data: { error: 'Cabang belum memiliki menu aktif untuk disimulasikan' } };
    }

    const chosen = eligible.slice(0, Math.min(2, eligible.length));
    const randomPin = String(Math.floor(100 + Math.random() * 900));
    const prefix = platform === 'GRABFOOD' ? 'GF' : platform === 'SHOPEEFOOD' ? 'SF' : 'GO';
    const simExternalId = `SIM-${prefix}-${Date.now()}`;

    const simPayload: NormalizedMerchantWebhookOrder = {
      platform,
      eventType: 'ORDER_CREATED',
      idempotencyKey: `sim:${simExternalId}`,
      externalOrderId: simExternalId,
      shortOrderCode: `${prefix}-${randomPin}`,
      pinCode: randomPin,
      customerName: String(payload.customerName || 'Budi (Uji Sandbox)').trim(),
      customerNotes: 'Simulasi Open Platform — sambal dipisah',
      driverName: 'Driver Sandbox',
      driverPlate: 'B 4501 POS',
      items: chosen.map((m: any, idx: number) => ({
        externalItemId: String(m.id),
        name: String(m.name),
        quantity: idx === 0 ? 2 : 1,
        unitPrice: Math.ceil((Number(m.price) * 1.2) / 500) * 500,
      })),
    };

    return ingestNormalizedMerchantOrder(admin, simPayload, {
      explicitBranchId: branchId,
      signatureVerified: true,
      rawPayload: simPayload,
      isSimulation: true,
    });
  }

  return { status: 400, data: { error: 'Aksi integrasi merchant tidak dikenal' } };
}
