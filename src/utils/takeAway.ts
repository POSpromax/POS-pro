import type { Order, OrderItem } from '../types/pos';
import { resolveOrderMerchantChannel } from './merchantChannel';

// Kasir menulis "TA" pada catatan item; pelanggan menulis "dibungkus".
const TAKE_AWAY_NOTE = /\b(?:ta|t\/a|bungkus|dibungkus|take\s*away|takeaway|bawa\s*pulang)\b/i;
const NOT_TAKE_AWAY = /\b(?:jangan|tidak|tdk|gak|nggak|ngga|ga|bukan|tanpa|batal)\s+(?:di\s*)?(?:bungkus|ta|take\s*away|takeaway|bawa\s*pulang)\b/i;

export const isTakeAwayNote = (note?: string | null): boolean =>
  Boolean(note && TAKE_AWAY_NOTE.test(note) && !NOT_TAKE_AWAY.test(note));

export interface TakeAwaySummary {
  /** Seluruh pesanan dibawa pulang. */
  all: boolean;
  /** Jumlah porsi yang dibungkus pada pesanan makan di tempat. */
  quantity: number;
}

export const summarizeTakeAway = (
  order: Pick<Order, 'type' | 'notes' | 'merchantChannel' | 'paymentMethod'> & { items?: Array<Pick<OrderItem, 'notes' | 'quantity'>> },
): TakeAwaySummary => {
  const items = order.items || [];
  const total = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  if (order.type === 'TAKE_AWAY' || resolveOrderMerchantChannel(order as Order) || isTakeAwayNote(order.notes)) {
    return { all: true, quantity: total };
  }
  const quantity = items.reduce((sum, item) => sum + (isTakeAwayNote(item.notes) ? Number(item.quantity) || 0 : 0), 0);
  return { all: total > 0 && quantity === total, quantity };
};
