import type { PaymentPortion } from '../shared/paymentPortions';
import type { Order, PaymentMethod } from '../types/pos';

export type OnlineMerchantChannel = 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD';

export const ONLINE_MERCHANT_CHANNELS: OnlineMerchantChannel[] = [
  'GRABFOOD',
  'SHOPEEFOOD',
  'GOFOOD',
];

export interface OnlineMerchantMeta {
  id: OnlineMerchantChannel;
  shortLabel: string;
  fullLabel: string;
  defaultCustomerName: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  activeBg: string;
  activeBorder: string;
}

export const ONLINE_MERCHANT_META: Record<OnlineMerchantChannel, OnlineMerchantMeta> = {
  GRABFOOD: {
    id: 'GRABFOOD',
    shortLabel: 'Grab',
    fullLabel: 'GrabFood',
    defaultCustomerName: 'GrabFood',
    badgeBg: '#DCFCE7',
    badgeText: '#166534',
    badgeBorder: '#86EFAC',
    activeBg: '#047857',
    activeBorder: '#047857',
  },
  SHOPEEFOOD: {
    id: 'SHOPEEFOOD',
    shortLabel: 'Shopee',
    fullLabel: 'ShopeeFood',
    defaultCustomerName: 'ShopeeFood',
    badgeBg: '#FFEDD5',
    badgeText: '#C2410C',
    badgeBorder: '#FDBA74',
    activeBg: '#EA580C',
    activeBorder: '#C2410C',
  },
  GOFOOD: {
    id: 'GOFOOD',
    shortLabel: 'Gojek',
    fullLabel: 'GoFood (Gojek)',
    defaultCustomerName: 'GoFood',
    badgeBg: '#ECFDF5',
    badgeText: '#065F46',
    badgeBorder: '#6EE7B7',
    activeBg: '#059669',
    activeBorder: '#047857',
  },
};

export const isOnlineMerchantChannel = (value: unknown): value is OnlineMerchantChannel => {
  const upper = String(value || '').trim().toUpperCase();
  return upper === 'GRABFOOD' || upper === 'SHOPEEFOOD' || upper === 'GOFOOD';
};

export const normalizeOnlineMerchantChannel = (value: unknown): OnlineMerchantChannel | undefined => {
  const upper = String(value || '').trim().toUpperCase();
  if (upper === 'GRAB' || upper === 'GRABFOOD') return 'GRABFOOD';
  if (upper === 'SHOPEE' || upper === 'SHOPEEFOOD') return 'SHOPEEFOOD';
  if (upper === 'GOJEK' || upper === 'GOFOOD') return 'GOFOOD';
  return undefined;
};

export const resolveOrderMerchantChannel = (
  order?: Pick<Order, 'merchantChannel' | 'paymentMethod'> | null,
): OnlineMerchantChannel | undefined => {
  if (!order) return undefined;
  return (
    normalizeOnlineMerchantChannel(order.merchantChannel)
    || normalizeOnlineMerchantChannel(order.paymentMethod)
  );
};

export const isOnlineMerchantOrder = (
  order?: Pick<Order, 'merchantChannel' | 'paymentMethod'> | null,
): boolean => Boolean(resolveOrderMerchantChannel(order));

export const isCashOrder = (
  order: Pick<Order, 'merchantChannel' | 'paymentMethod'>,
): boolean => {
  if (resolveOrderMerchantChannel(order)) return false;
  return !order.paymentMethod || order.paymentMethod === 'CASH';
};

export const isNonCashOrder = (
  order: Pick<Order, 'merchantChannel' | 'paymentMethod'>,
): boolean => !isCashOrder(order);

export const formatPaymentMethodLabel = (
  method?: PaymentMethod | string,
  merchantChannel?: OnlineMerchantChannel,
): string => {
  const merchant = normalizeOnlineMerchantChannel(merchantChannel) || normalizeOnlineMerchantChannel(method);
  if (merchant) return ONLINE_MERCHANT_META[merchant].fullLabel;
  const upper = String(method || 'CASH').toUpperCase();
  if (upper === 'CASH') return 'TUNAI';
  return upper;
};

type PaidOrder = Pick<Order, 'merchantChannel' | 'paymentMethod' | 'payments' | 'total'>;

/** Bagian order yang dibayar dengan metode ini; pesanan online merchant selalu 0. */
export const paidByMethod = (order: PaidOrder, method: PaymentPortion['method']): number => {
  if (resolveOrderMerchantChannel(order)) return 0;
  if (order.payments?.length) return order.payments.filter((part) => part.method === method).reduce((sum, part) => sum + part.amount, 0);
  return (order.paymentMethod || 'CASH') === method ? order.total : 0;
};

/** Bagian nontunai di kasir (tanpa pesanan online merchant). */
export const paidNonCash = (order: PaidOrder): number =>
  resolveOrderMerchantChannel(order) ? 0 : order.total - paidByMethod(order, 'CASH');

/** "TUNAI", atau "TUNAI + QRIS" bila dibagi. */
export const formatOrderPayment = (order: Pick<Order, 'merchantChannel' | 'paymentMethod' | 'payments'>): string =>
  order.payments?.length
    ? order.payments.map((part) => formatPaymentMethodLabel(part.method)).join(' + ')
    : formatPaymentMethodLabel(order.paymentMethod, order.merchantChannel);

export const DEFAULT_MERCHANT_CUSTOMER_NAMES = new Set(
  Object.values(ONLINE_MERCHANT_META).map((m) => m.defaultCustomerName.toLowerCase()),
);
