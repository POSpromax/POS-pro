import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { withEffectiveMenuStock } from '../src/utils/menuStock';
import { selectCashierShiftOrders, selectKitchenDisplayOrders } from '../src/utils/orderQueue';
import {
  createSelfOrderSessionToken,
  hashSelfOrderSessionToken,
  verifySelfOrderSessionToken,
} from '../src/server/selfOrderSessionToken';
import {
  deriveDeterministicOrderRequestId,
  normalizeMerchantWebhookPayload,
  verifyMerchantWebhookSignature,
} from '../src/server/merchantOpenPlatform';
import { handleOrderRequest } from '../src/server/orderManagement';
import type { MenuItem, Order, RawMaterial } from '../src/types/pos';

const BRANCH = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';
const TABLE_ID = '33333333-3333-4333-8333-333333333333';
const SHIFT_OLD = '44444444-4444-4444-8444-444444444444';
const SHIFT_NEW = '55555555-5555-4555-8555-555555555555';
const MENU_BAKSO = '66666666-6666-4666-8666-666666666666';
const MENU_ESTEH = '77777777-7777-4777-8777-777777777777';
const RAW_DAGING = '88888888-8888-4888-8888-888888888888';
const ORDER_ACTIVE = '99999999-9999-4999-8999-999999999999';

test('reservasi stok UNPAID langsung mengurangi porsi siap jual, tidak terpotong 2x saat PAID, dan pulih saat CANCELLED', () => {
  const rawInitial: RawMaterial[] = [
    {
      id: RAW_DAGING,
      name: 'Adonan Bakso',
      unit: 'gram',
      stockQuantity: 300, // Cukup untuk 3 porsi @100g
      minStockThreshold: 100,
      costPerUnit: 100,
      branchId: BRANCH,
      branchName: 'Cabang Pusat',
    },
  ];
  const menus: MenuItem[] = [
    {
      id: MENU_BAKSO,
      name: 'Bakso Urat',
      category: 'BAKSO',
      price: 20000,
      image: '',
      hppCost: 10000,
      ingredients: [{ rawMaterialId: RAW_DAGING, rawMaterialName: 'Adonan Bakso', amountNeeded: 100, unit: 'gram' }],
      isAvailable: true,
    },
    {
      id: MENU_ESTEH,
      name: 'Kerupuk Kaleng',
      category: 'KRIUK',
      price: 5000,
      image: '',
      hppCost: 2000,
      ingredients: [],
      isAvailable: true,
      stockCount: 2,
    },
  ];

  // 1. Awal: 3 porsi Bakso, 2 porsi Kerupuk
  const initial = withEffectiveMenuStock(menus, rawInitial, []);
  assert.equal(initial[0].stockCount, 3);
  assert.equal(initial[0].isAvailable, true);
  assert.equal(initial[1].stockCount, 2);
  assert.equal(initial[1].isAvailable, true);

  // 2. Meja 1 pesan 2 Bakso & 2 Kerupuk (UNPAID) -> sisa Bakso = 1, Kerupuk = 0 (otomatis Habis)
  const unpaidOrder: Pick<Order, 'id' | 'type' | 'status' | 'paymentStatus' | 'items'> = {
    id: ORDER_ACTIVE,
    type: 'DINE_IN',
    status: 'COOKING',
    paymentStatus: 'UNPAID',
    items: [
      { id: 'i1', menuId: MENU_BAKSO, menuName: 'Bakso Urat', price: 20000, quantity: 2, category: 'BAKSO' },
      { id: 'i2', menuId: MENU_ESTEH, menuName: 'Kerupuk Kaleng', price: 5000, quantity: 2, category: 'KRIUK' },
    ],
  };
  const duringUnpaid = withEffectiveMenuStock(menus, rawInitial, [unpaidOrder]);
  assert.equal(duringUnpaid[0].stockCount, 1);
  assert.equal(duringUnpaid[0].isAvailable, true);
  assert.equal(duringUnpaid[1].stockCount, 0);
  assert.equal(duringUnpaid[1].isAvailable, false, 'menu dengan sisa reservasi 0 wajib ditandai habis');

  // 3. Saat LUNAS (PAID): ledger fisik berkurang 200g -> 100g, dan reservasi UNPAID dilepas -> tetap 1 porsi (tidak dobel potong!)
  const rawAfterPaid: RawMaterial[] = [{ ...rawInitial[0], stockQuantity: 100 }];
  const paidOrder = { ...unpaidOrder, paymentStatus: 'PAID' as const };
  const afterPaid = withEffectiveMenuStock(
    [menus[0], { ...menus[1], stockCount: 0 }],
    rawAfterPaid,
    [paidOrder],
  );
  assert.equal(afterPaid[0].stockCount, 1, 'stok tidak boleh terpotong dua kali saat PAID');

  // 4. Bila dibatalkan sebelum bayar (CANCELLED): reservasi lepas -> kembali 3 porsi & 2 kerupuk
  const cancelledUnpaid = { ...unpaidOrder, status: 'CANCELLED' as const };
  const afterVoid = withEffectiveMenuStock(menus, rawInitial, [cancelledUnpaid]);
  assert.equal(afterVoid[0].stockCount, 3);
  assert.equal(afterVoid[1].stockCount, 2);
  assert.equal(afterVoid[1].isAvailable, true);
});

test('tiket PAID yang masih dimasak tetap tampil di KDS saat pergantian shift tetapi keluar dari antrean kasir baru', () => {
  const now = Date.parse('2026-12-09T08:00:00.000Z');
  const paidCookingFromPrevShift: Order = {
    id: ORDER_ACTIVE,
    orderNumber: 'GF-001',
    customerName: 'GrabFood #GF-109',
    tableNumber: '',
    type: 'TAKE_AWAY',
    merchantChannel: 'GRABFOOD',
    items: [{ id: 'i1', menuId: MENU_BAKSO, menuName: 'Bakso Urat', price: 24000, quantity: 2, category: 'BAKSO' }],
    subtotal: 48000,
    tax: 0,
    discount: 0,
    total: 48000,
    paymentMethod: 'GRABFOOD',
    paymentStatus: 'PAID',
    status: 'COOKING',
    createdAt: '2026-12-09T07:55:00.000Z',
    updatedAt: '2026-12-09T07:56:00.000Z',
    shiftId: SHIFT_OLD,
    createdShiftId: SHIFT_OLD,
    paidShiftId: SHIFT_OLD,
    branchId: BRANCH,
    cashierName: 'GRABFOOD API',
    source: 'MERCHANT_API',
  };

  const newShift = { id: SHIFT_NEW, status: 'OPEN' as const };
  const cashierQueue = selectCashierShiftOrders([paidCookingFromPrevShift], newShift);
  const kdsQueue = selectKitchenDisplayOrders([paidCookingFromPrevShift], newShift, now);

  assert.equal(cashierQueue.length, 0, 'order PAID shift lama tidak membebani antrean kasir shift baru');
  assert.equal(kdsQueue.length, 1, 'KDS wajib tetap menampilkan order PAID yang masih COOKING lintas pergantian shift');

  const completedOrder = { ...paidCookingFromPrevShift, status: 'COMPLETED' as const };
  assert.equal(selectKitchenDisplayOrders([completedOrder], newShift, now).length, 0);
});

test('token perangkat Self-Order mengizinkan Tambah Pesanan hanya dari HP pemesan awal dan menolak HP iseng', async () => {
  const tokenA = createSelfOrderSessionToken();
  const hashA = await hashSelfOrderSessionToken(tokenA);
  const tokenPrankster = createSelfOrderSessionToken();

  assert.equal(await verifySelfOrderSessionToken(tokenA, hashA, new Date(Date.now() + 60_000).toISOString()), true);
  assert.equal(await verifySelfOrderSessionToken(tokenPrankster, hashA, new Date(Date.now() + 60_000).toISOString()), false);
  assert.equal(await verifySelfOrderSessionToken(tokenA, hashA, new Date(Date.now() - 1_000).toISOString()), false);
  assert.equal(await verifySelfOrderSessionToken(tokenA, null), false);

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

  let appendedRpcCalled = false;
  const admin = createClient('https://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/rest/v1/branches') {
          return json({ id: BRANCH, tenant_id: TENANT, is_active: true });
        }
        if (url.pathname === '/rest/v1/restaurant_tables') {
          return json({
            id: TABLE_ID,
            number: '5',
            status: 'OCCUPIED',
            self_order_enabled: true,
            active_order_id: ORDER_ACTIVE,
            self_order_session_token_hash: hashA,
            self_order_session_expires_at: new Date(Date.now() + 3600_000).toISOString(),
          });
        }
        if (url.pathname === '/rest/v1/orders') {
          const select = url.searchParams.get('select') || '';
          if (select.includes('order_items!order_items_order_id_fkey(menu_item_id,quantity)')) {
            return json([]);
          }
          if (init?.method === 'HEAD') {
            return new Response(null, { status: 200, headers: { 'Content-Range': '0-0/1' } });
          }
          return json({
            id: ORDER_ACTIVE,
            branch_id: BRANCH,
            order_number: 'SO-TEST5',
            daily_number: 5,
            customer_name: 'Gugun',
            order_type: 'DINE_IN',
            subtotal_amount: 30000,
            discount_amount: 0,
            tax_amount: 0,
            total_amount: 30000,
            payment_status: 'UNPAID',
            status: 'NEW',
            created_at: '2026-12-09T09:00:00.000Z',
            updated_at: '2026-12-09T09:10:00.000Z',
            shift_id: SHIFT_NEW,
            source: 'SELF_ORDER',
            notes: JSON.stringify({ tableNumber: '5' }),
            restaurant_tables: { number: '5' },
          });
        }
        if (url.pathname === '/rest/v1/cashier_shifts') {
          return json({ id: SHIFT_NEW });
        }
        if (url.pathname === '/rest/v1/menu_items') {
          return json([{ id: MENU_ESTEH, name: 'Es Teh Manis', category: 'MINUMAN', price: 5000, is_available: true, stock_count: 10 }]);
        }
        if (url.pathname === '/rest/v1/condiment_groups') return json([]);
        if (url.pathname === '/rest/v1/tenant_config') return json({ kds_config: {} });
        if (url.pathname === '/rest/v1/branch_operational_config') return json({ condiment_scopes: {} });
        if (url.pathname === '/rest/v1/menu_item_ingredients') return json([]);
        if (url.pathname === '/rest/v1/rpc/append_self_order_items') {
          appendedRpcCalled = true;
          return json({ order_id: ORDER_ACTIVE, created: false, appended: true });
        }
        if (url.pathname === '/rest/v1/order_items') {
          return json([
            { id: 'item-1', order_id: ORDER_ACTIVE, menu_item_id: MENU_BAKSO, item_name: 'Bakso Urat', unit_price: 20000, quantity: 1, kitchen_status: 'DONE', modifiers: [], created_at: '2026-12-09T09:00:00.000Z' },
            { id: 'item-2', order_id: ORDER_ACTIVE, menu_item_id: MENU_ESTEH, item_name: 'Es Teh Manis', unit_price: 5000, quantity: 2, kitchen_status: 'PENDING', modifiers: [], created_at: '2026-12-09T09:10:00.000Z' },
          ]);
        }
        assert.fail(`Unexpected endpoint: ${url.pathname}`);
      },
    },
  });

  // 1. HP iseng tanpa token / token salah mencoba tambah pesanan ke Meja 5 -> DITOLAK 409!
  const prankAttempt = await handleOrderRequest(
    'POST',
    {
      branchId: BRANCH,
      order: {
        source: 'SELF_ORDER',
        tableNumber: '5',
        customerName: 'Iseng',
        appendToOrderId: ORDER_ACTIVE,
        tableSessionToken: tokenPrankster,
        items: [{ menuId: MENU_ESTEH, menuName: 'Es Teh Manis', quantity: 2, price: 5000 }],
      },
    },
    '',
    admin,
  );
  assert.equal(prankAttempt.status, 409);
  assert.equal(appendedRpcCalled, false);

  // 2. HP pemesan pertama (memegang tokenA yang sah) menambah 2 Es Teh ke Meja 5 -> SUKSES 200!
  const legitimateAddon = await handleOrderRequest(
    'POST',
    {
      branchId: BRANCH,
      order: {
        source: 'SELF_ORDER',
        tableNumber: '5',
        customerName: 'Gugun',
        appendToOrderId: ORDER_ACTIVE,
        tableSessionToken: tokenA,
        items: [{ menuId: MENU_ESTEH, menuName: 'Es Teh Manis', quantity: 2, price: 5000 }],
      },
    },
    '',
    admin,
  );
  assert.equal(legitimateAddon.status, 200);
  assert.equal(appendedRpcCalled, true);
  assert.equal((legitimateAddon.data as any).items.length, 2);
});

test('Open Platform GrabFood, ShopeeFood, dan GoFood: verifikasi HMAC, normalisasi payload, dan kunci idempotensi', async () => {
  const secret = 'test-merchant-webhook-secret';
  const grabRaw = JSON.stringify({
    eventID: 'evt-grab-001',
    order: {
      orderID: '1029384756',
      merchantID: 'IDGFSTI001',
      shortOrderNumber: 'GF-482',
      state: 'ACCEPTED',
      receiver: { name: 'Rina' },
      driver: { name: 'Pak Budi', licencePlate: 'B 1234 XYZ' },
      currency: { exponent: 2 },
      price: { subtotal: 5400000, commission: 1080000, merchantNet: 4320000 },
      items: [{ id: 'GF-BAKSO-01', name: 'Bakso Urat Spesial', quantity: 2, price: 2700000, modifiers: [{ name: 'Kuah Pedas' }] }],
    },
  });

  // Buat HMAC-SHA256 hex untuk pengujian
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(grabRaw));
  const validHexSig = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, '0')).join('');

  assert.equal(await verifyMerchantWebhookSignature(grabRaw, validHexSig, secret), true);
  assert.equal(await verifyMerchantWebhookSignature(grabRaw, `sha256=${validHexSig}`, secret), true);
  assert.equal(await verifyMerchantWebhookSignature(grabRaw, 'deadbeef', secret), false);

  const normGrab = normalizeMerchantWebhookPayload('GRABFOOD', JSON.parse(grabRaw));
  assert.ok(normGrab);
  assert.equal(normGrab.shortOrderCode, 'GF-482');
  assert.equal(normGrab.grossAmount, 54000, 'minor unit sen x100 dinormalisasi otomatis ke Rupiah');
  assert.equal(normGrab.commissionAmount, 10800);
  assert.equal(normGrab.items[0].unitPrice, 27000);
  assert.equal(normGrab.driverPlate, 'B 1234 XYZ');

  const normShopee = normalizeMerchantWebhookPayload('SHOPEEFOOD', {
    msg_id: 'sp-99',
    data: {
      order_id: 'SPF-778899',
      store_id: '209911',
      pick_up_code: 'S-88',
      customer_name: 'Andi',
      total_dish_price: 36000,
      dishes: [{ dish_id: 'SF-MIE-1', dish_name: 'Mie Ayam Bakso', qty: 1, price: 36000 }],
    },
  });
  assert.ok(normShopee);
  assert.equal(normShopee.shortOrderCode, 'S-88');
  assert.equal(normShopee.items[0].name, 'Mie Ayam Bakso');

  const normGoFood = normalizeMerchantWebhookPayload('GOFOOD', {
    event_id: 'go-11',
    event_name: 'order.created',
    order: {
      order_number: 'F-99112233',
      outlet_id: 'G-5544',
      pin: '4912',
      customer: { name: 'Dewi' },
      total_amount: 45000,
      items: [{ external_id: 'GO-BAKSO-1', name: 'Bakso Campur', quantity: 2, unit_price: 22500 }],
    },
  });
  assert.ok(normGoFood);
  assert.equal(normGoFood.pinCode, '4912');
  assert.equal(normGoFood.grossAmount, 45000);

  const id1 = await deriveDeterministicOrderRequestId('GRABFOOD', BRANCH, '1029384756');
  const id2 = await deriveDeterministicOrderRequestId('GRABFOOD', BRANCH, '1029384756');
  const id3 = await deriveDeterministicOrderRequestId('SHOPEEFOOD', BRANCH, '1029384756');
  assert.equal(id1, id2, 'retry webhook yang sama harus menghasilkan UUID client_request_id identik');
  assert.notEqual(id1, id3);
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
