import type { Order, OrderItem } from '../types/pos';
import type { PaymentPortion } from '../shared/paymentPortions';

export type TenderMethod = 'CASH' | 'QRIS' | 'DEBIT';
/** Satu baris pembayaran. `paid` hanya berbeda dari `amount` untuk tunai (ada kembalian). */
export interface Tender { method: TenderMethod; amount: number; paid: number }

export const MAX_TENDERS = 10;
const MAX_REASONABLE_CHANGE = 1_000_000;

/** Bagi rata tanpa selisih: sisa pembulatan masuk ke orang pertama. */
export const splitEvenly = (total: number, people: number): number[] => {
  const share = Math.floor(total / people);
  return Array.from({ length: people }, (_, index) => (index === 0 ? total - share * (people - 1) : share));
};

export const tenderChange = (tenders: Tender[]): number =>
  tenders.reduce((sum, tender) => sum + Math.max(0, tender.paid - tender.amount), 0);

/** Alasan pembayaran belum bisa diproses, atau '' bila sudah pas. */
export const tenderProblem = (tenders: Tender[], total: number): string => {
  const rupiah = (value: number) => `Rp ${value.toLocaleString('id-ID')}`;
  if (tenders.some((tender) => tender.amount <= 0)) return 'Isi jumlah di setiap baris, atau hapus baris yang tidak dipakai.';
  const difference = total - tenders.reduce((sum, tender) => sum + tender.amount, 0);
  if (difference > 0) return `Masih kurang ${rupiah(difference)}`;
  if (difference < 0) return `Kelebihan ${rupiah(-difference)}`;
  const short = tenders.find((tender) => tender.paid < tender.amount);
  if (short) return `Uang tunai kurang ${rupiah(short.amount - short.paid)}`;
  if (tenders.some((tender) => tender.paid - tender.amount > MAX_REASONABLE_CHANGE)) {
    return 'Kembaliannya lebih dari Rp 1.000.000. Periksa lagi uang yang diterima.';
  }
  return '';
};

export type SplitSelection = Record<string, number>;

/** Pratinjau pisah tagihan; rumusnya sama dengan split_order di database. */
export const previewSplit = (
  order: Pick<Order, 'items' | 'subtotal' | 'discount' | 'tax' | 'total'>,
  selection: SplitSelection,
) => {
  const take = (item: OrderItem) => Math.min(item.quantity, Math.max(0, selection[item.id] || 0));
  const quantity = order.items.reduce((sum, item) => sum + take(item), 0);
  const totalQuantity = order.items.reduce((sum, item) => sum + item.quantity, 0);
  const moved = order.items.reduce((sum, item) => sum + take(item) * item.price, 0);
  const discount = order.subtotal > 0 ? Math.min(moved, Math.floor((order.discount * moved) / order.subtotal)) : 0;
  const base = order.subtotal - order.discount;
  const tax = base > 0 ? Math.min(order.tax, Math.floor((order.tax * (moved - discount)) / base)) : 0;
  const splitTotal = moved - discount + tax;
  return { quantity, splitTotal, remainingTotal: order.total - splitTotal, isValid: quantity > 0 && quantity < totalQuantity };
};

/** Satu struk untuk beberapa tagihan yang dibayar bersama. Hanya untuk dicetak, tidak disimpan. */
export const buildJointReceipt = (orders: Order[]): Order => {
  if (orders.length === 1) return orders[0];
  const [first, ...rest] = orders;
  const sum = (pick: (order: Order) => number | undefined) => orders.reduce((total, order) => total + (pick(order) || 0), 0);
  const unique = (values: string[]) => [...new Set(values.filter((value) => value && value !== '-'))].join(', ');
  const portions = new Map<PaymentPortion['method'], number>();
  for (const order of orders) {
    const parts = order.payments?.length ? order.payments : [{ method: (order.paymentMethod || 'CASH') as PaymentPortion['method'], amount: order.total }];
    for (const part of parts) portions.set(part.method, (portions.get(part.method) || 0) + part.amount);
  }
  const payments = [...portions].map(([method, amount]) => ({ method, amount }));
  return {
    ...first,
    orderNumber: `${first.orderNumber} +${rest.length}`,
    customerName: unique(orders.map((order) => order.customerName)) || 'Guest',
    tableNumber: unique(orders.map((order) => order.tableNumber)),
    type: orders.every((order) => order.type === 'TAKE_AWAY') ? 'TAKE_AWAY' : 'DINE_IN',
    items: orders.flatMap((order) => order.items),
    subtotal: sum((order) => order.subtotal),
    discount: sum((order) => order.discount),
    tax: sum((order) => order.tax),
    total: sum((order) => order.total),
    cashPaid: sum((order) => order.cashPaid),
    change: sum((order) => order.change),
    paymentMethod: payments[0].method,
    payments: payments.length > 1 ? payments : undefined,
  };
};
