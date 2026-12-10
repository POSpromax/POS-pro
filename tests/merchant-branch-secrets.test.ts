import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  handleIncomingMerchantWebhook,
  ingestNormalizedMerchantOrder,
  signMerchantWebhookBody,
  verifyMerchantWebhookSignature,
} from '../src/server/merchantOpenPlatform';

const BRANCH_A = '00000000-0000-4000-a000-0000000000aa';
const BRANCH_B = '00000000-0000-4000-a000-0000000000bb';
const SECRET_A = 'a'.repeat(64);

// Admin palsu: setiap from(table) mengembalikan rantai query yang bisa di-await
// (daftar baris) maupun maybeSingle() (baris pertama).
function fakeAdmin(tables: Record<string, unknown[]>) {
  return {
    from(table: string) {
      const rows = tables[table] ?? [];
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: any, reject: any) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
      };
      return chain;
    },
  } as any;
}

test('tanda tangan buatan server lolos verifikasi webhook', async () => {
  const body = JSON.stringify({ event: 'PING' });
  const sig = await signMerchantWebhookBody(body, SECRET_A);
  assert.equal(await verifyMerchantWebhookSignature(body, `sha256=${sig}`, SECRET_A), true);
  assert.equal(await verifyMerchantWebhookSignature(body, `sha256=${sig}`, 'b'.repeat(64)), false);
});

test('webhook memakai secret per cabang: PING sah dijawab PONG, tanda tangan salah ditolak', async () => {
  delete process.env.GRABFOOD_WEBHOOK_SECRET;
  const admin = fakeAdmin({
    merchant_integration_secrets: [{ platform: 'GRABFOOD', webhook_secret: SECRET_A, client_secret: null }],
  });
  const body = JSON.stringify({ event: 'PING' });
  const sig = await signMerchantWebhookBody(body, SECRET_A);

  const ok = await handleIncomingMerchantWebhook('grabfood', body, { 'x-webhook-signature': `sha256=${sig}` }, BRANCH_A, admin);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.event, 'PONG');

  const bad = await handleIncomingMerchantWebhook('grabfood', body, { 'x-webhook-signature': 'sha256=deadbeef' }, BRANCH_A, admin);
  assert.equal(bad.status, 401);
});

test('tanpa secret cabang maupun env, webhook gagal-tertutup (503)', async () => {
  delete process.env.SHOPEEFOOD_WEBHOOK_SECRET;
  const res = await handleIncomingMerchantWebhook('shopeefood', '{}', {}, BRANCH_A, fakeAdmin({}));
  assert.equal(res.status, 503);
});

test('secret cabang A tidak bisa menembak order ke cabang B lewat Store ID', async () => {
  const admin = fakeAdmin({
    merchant_integrations: [{ branch_id: BRANCH_B, is_enabled: true, platform_fee_percent: 20 }],
  });
  const res = await ingestNormalizedMerchantOrder(
    admin,
    {
      platform: 'GRABFOOD',
      eventType: 'ORDER_CREATED',
      externalStoreId: 'STORE-B',
      externalOrderId: 'GF-1',
      shortOrderCode: 'GF-1',
      items: [],
    } as any,
    { explicitBranchId: BRANCH_A, signatureVerified: true, rawPayload: {}, verifiedBranchId: BRANCH_A },
  );
  assert.equal(res.status, 403);
});
