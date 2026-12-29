/** Bagian pembayaran satu order bila dibayar dengan lebih dari satu metode. */
export interface PaymentPortion { method: 'CASH' | 'QRIS' | 'DEBIT' | 'TRANSFER'; amount: number }

const METHODS = new Set(['CASH', 'QRIS', 'DEBIT', 'TRANSFER']);

/**
 * Rincian yang ditulis settle_orders ke orders.notes. Kosong untuk order yang
 * dibayar satu metode; pemakainya cukup membaca payment_method seperti biasa.
 */
export const parsePaymentPortions = (notes: unknown): PaymentPortion[] => {
  let raw: unknown;
  try {
    raw = (typeof notes === 'string' ? JSON.parse(notes) : notes as any)?.payments;
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const totals = new Map<PaymentPortion['method'], number>();
  for (const row of raw) {
    const amount = Number(row?.amount) || 0;
    if (METHODS.has(row?.method) && amount > 0) totals.set(row.method, (totals.get(row.method) || 0) + amount);
  }
  return totals.size > 1 ? [...totals].map(([method, amount]) => ({ method, amount })) : [];
};
