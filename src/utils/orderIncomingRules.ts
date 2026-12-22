/**
 * Aturan deteksi pesanan pelanggan masuk (self-order meja & merchant online).
 *
 * Dipisahkan dari App agar mudah diuji dan dipakai SATU jalur oleh:
 * - pemantau realtime POS/KDS (refresh penuh, sinkron inkremental, refetch bertarget)
 * - pemantau saat kasir berada di tab lain (Meja, Shift, Pengaturan, dll.)
 *
 * Prinsip:
 * 1. Notifikasi & auto-cetak hanya untuk pesanan pelanggan (SELF_ORDER/MERCHANT_API)
 *    yang jumlah itemnya NAIK dibanding yang sudah diketahui, ATAU pesanan baru
 *    yang dibuat setelah terminal aktif (baseline) — termasuk saat muat awal.
 * 2. `knownQty` dan `notifiedQty` dipakai bersama lintas-effect: tidak hilang saat
 *    pindah tab (effect remount) dan tidak memicu notifikasi ganda.
 * 3. Nilai hanya naik (monoton): respons lama yang datang terlambat tidak boleh
 *    menurunkan jumlah yang sudah diketahui/diberitahukan.
 */

export interface IncomingOrderSnapshot {
  id: string;
  source?: string | null;
  status?: string | null;
  createdAt?: string | null;
  items?: Array<{ quantity?: number | null }> | null;
}

export interface IncomingOrderTracker {
  /** Jumlah item terbesar yang pernah terlihat per order. */
  knownQty: Map<string, number>;
  /** Jumlah item terbesar yang sudah memicu notifikasi (alarm/auto-cetak atau bunyi order umum). */
  notifiedQty: Map<string, number>;
  /** Epoch ms saat terminal aktif; order yang dibuat sebelum ini dianggap lama. */
  baselineAt: number;
}

export const createIncomingOrderTracker = (baselineAt = Date.now()): IncomingOrderTracker => ({
  knownQty: new Map<string, number>(),
  notifiedQty: new Map<string, number>(),
  baselineAt,
});

export const isCustomerOrderSource = (source?: string | null): boolean => (
  source === 'SELF_ORDER' || source === 'MERCHANT_API'
);

export const incomingOrderQty = (order: Pick<IncomingOrderSnapshot, 'items'>): number => (
  (order.items || []).reduce((sum, item) => sum + Math.max(0, Number(item?.quantity) || 0), 0)
);

export interface IncomingObservation<T extends IncomingOrderSnapshot> {
  /** Pesanan pelanggan baru / bertambah yang wajib memicu notifikasi & auto-cetak. */
  customerOrders: T[];
  /** Pesanan non-pelanggan (input kasir terminal lain) yang baru/bertambah. */
  otherNewOrders: T[];
}

export function observeIncomingOrders<T extends IncomingOrderSnapshot>(
  orders: T[],
  tracker: IncomingOrderTracker,
): IncomingObservation<T> {
  const customerOrders: T[] = [];
  const otherNewOrders: T[] = [];

  for (const order of orders) {
    const qty = incomingOrderQty(order);
    const hadKnown = tracker.knownQty.has(order.id);
    const known = tracker.knownQty.get(order.id) || 0;
    const notified = tracker.notifiedQty.get(order.id) || 0;
    const created = new Date(order.createdAt || 0).getTime();
    const arrivedThisSession = Number.isFinite(created) && created >= tracker.baselineAt;
    const increased = qty > known;
    // Order yang baru pertama kali terlihat: hanya dianggap "baru" bila dibuat
    // setelah terminal aktif. Order lama (sebelum login/muat ulang) tidak
    // memicu alarm/print berulang saat muat awal.
    const isNewForSession = arrivedThisSession || (!hadKnown ? false : increased);
    const eligible = order.status !== 'CANCELLED' && qty > 0 && isNewForSession;

    if (eligible && qty > notified) {
      if (isCustomerOrderSource(order.source)) {
        customerOrders.push(order);
      } else {
        otherNewOrders.push(order);
      }
      tracker.notifiedQty.set(order.id, Math.max(notified, qty));
    }

    // Selalu perbarui known secara monoton, termasuk order yang tidak lolos
    // filter, agar peningkatan berikutnya terdeteksi dan respons lama tidak
    // menurunkannya.
    if (!hadKnown || qty > known) tracker.knownQty.set(order.id, qty);
  }

  return { customerOrders, otherNewOrders };
}
