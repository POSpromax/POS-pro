import type { OnlineMerchantChannel } from '../types/pos';
import { getSupabase } from '../lib/supabase';

export interface MerchantIntegrationConfigItem {
  platform: OnlineMerchantChannel;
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
  webhookSecretSource?: 'BRANCH' | 'ENV' | 'NONE';
  webhookSecretHint?: string;
  clientSecretConfigured?: boolean;
  oauthCredentialsConfigured: boolean;
  lastWebhookAt: string | null;
  lastError: string | null;
}

export interface MerchantMenuMappingItem {
  id: string;
  platform: OnlineMerchantChannel;
  menuItemId: string;
  externalItemId: string;
  externalItemName: string;
  platformPrice: number | null;
  isActive: boolean;
}

export interface MerchantWebhookEventLog {
  id: string;
  platform: OnlineMerchantChannel;
  eventType: string;
  externalOrderId: string;
  orderId: string | null;
  signatureVerified: boolean;
  processingStatus: string;
  errorMessage: string | null;
  receivedAt: string;
}

export interface MerchantIntegrationOverview {
  schemaReady: boolean;
  branchId: string;
  webhookUrls: Record<OnlineMerchantChannel, string>;
  integrations: MerchantIntegrationConfigItem[];
  mappings: MerchantMenuMappingItem[];
  recentEvents: MerchantWebhookEventLog[];
}

async function token(): Promise<string> {
  const { data } = await getSupabase().auth.getSession();
  return data.session?.access_token || '';
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const accessToken = await token();
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Layanan Open Platform Merchant belum dapat dihubungi');
  }
  return data as T;
}

export const getBranchMerchantIntegrations = (branchId: string): Promise<MerchantIntegrationOverview> =>
  request<MerchantIntegrationOverview>(`/api/merchant-integrations?branchId=${encodeURIComponent(branchId)}`);

export const saveBranchMerchantIntegration = (
  branchId: string,
  config: Partial<MerchantIntegrationConfigItem> & { platform: OnlineMerchantChannel },
): Promise<{ ok: true }> =>
  request<{ ok: true }>('/api/merchant-integrations', {
    method: 'POST',
    body: JSON.stringify({
      action: 'SAVE_INTEGRATION',
      branchId,
      ...config,
    }),
  });

export const autoMapBranchMerchantMenus = (
  branchId: string,
  platform: OnlineMerchantChannel,
  markupPercent: number,
  rounding: 100 | 500 | 1000 = 500,
): Promise<{ ok: true; mappedCount: number }> =>
  request<{ ok: true; mappedCount: number }>('/api/merchant-integrations', {
    method: 'POST',
    body: JSON.stringify({
      action: 'AUTO_MAP_MENUS',
      branchId,
      platform,
      markupPercent,
      rounding,
    }),
  });

export const saveBranchMerchantMenuMapping = (
  branchId: string,
  params: {
    platform: OnlineMerchantChannel;
    menuItemId: string;
    externalItemId: string;
    externalItemName?: string;
    platformPrice?: number | null;
    isActive?: boolean;
  },
): Promise<{ ok: true }> =>
  request<{ ok: true }>('/api/merchant-integrations', {
    method: 'POST',
    body: JSON.stringify({
      action: 'SAVE_MENU_MAPPING',
      branchId,
      ...params,
    }),
  });

export const simulateBranchMerchantOrder = (
  branchId: string,
  platform: OnlineMerchantChannel,
  customerName?: string,
): Promise<{ ok: true; orderId: string; orderNumber: string; shortOrderCode: string; grossTotal: number }> =>
  request('/api/merchant-integrations', {
    method: 'POST',
    body: JSON.stringify({
      action: 'SIMULATE_ORDER',
      branchId,
      platform,
      customerName,
    }),
  });

export interface MerchantSecretResult {
  ok: true;
  /** Hanya terisi sekali saat GENERATE: tampilkan untuk disalin ke portal partner. */
  webhookSecret: string | null;
  webhookSecretHint: string;
  clientSecretConfigured: boolean;
}

const integrationAction = <T>(branchId: string, platform: OnlineMerchantChannel, action: string, extra: Record<string, unknown> = {}) =>
  request<T>('/api/merchant-integrations', {
    method: 'POST',
    body: JSON.stringify({ branchId, platform, action, ...extra }),
  });

export const generateMerchantWebhookSecret = (branchId: string, platform: OnlineMerchantChannel) =>
  integrationAction<MerchantSecretResult>(branchId, platform, 'GENERATE_WEBHOOK_SECRET');

export const saveMerchantSecrets = (
  branchId: string,
  platform: OnlineMerchantChannel,
  secrets: { webhookSecret?: string; clientSecret?: string },
) => integrationAction<MerchantSecretResult>(branchId, platform, 'SAVE_SECRETS', secrets);

export const clearMerchantWebhookSecret = (branchId: string, platform: OnlineMerchantChannel) =>
  integrationAction<MerchantSecretResult>(branchId, platform, 'CLEAR_WEBHOOK_SECRET');

export interface MerchantWebhookTestResult {
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  url: string;
  error?: string;
  response?: Record<string, unknown>;
}

export const testMerchantWebhook = (branchId: string, platform: OnlineMerchantChannel) =>
  integrationAction<MerchantWebhookTestResult>(branchId, platform, 'TEST_WEBHOOK');
