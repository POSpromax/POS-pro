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
 * 3. Kasir mengedit bill (termasuk menambah item lalu langsung Bayar) menulis
 *    ulang SEMUA baris item dengan ID baru, sedangkan tambahan dari HP pelanggan
 *    mempertahankan baris lama. Hanya yang kedua yang mencetak tiket dapur, dan
 *    hanya item tambahannya. Dulu keduanya disamakan sehingga tiket dapur penuh
 *    ikut tercetak lagi bersama struk pembayaran.
 * 4. Nilai hanya naik (monoton): respons lama yang datang terlambat tidak boleh
 *    menurunkan jumlah yang sudah diketahui/diberitahukan.
 */

export interface IncomingOrderSnapshot {
  id: string;
  source?: string | null;
  status?: string | null;
  createdAt?: string | null;
  paymentStatus?: string | null;
  items?: Array<{ id?: string | null; quantity?: number | null }> | null;
}

export interface IncomingOrderTracker {
  /** Jumlah item terbesar yang pernah terlihat per order. */
  knownQty: Map<string, number>;
  /** Jumlah item terbesar yang sudah memicu notifikasi (alarm/auto-cetak atau bunyi order umum). */
  notifiedQty: Map<string, number>;
  /** Seluruh ID baris item yang pernah terlihat per order. */
  seenItemIds: Map<string, Set<string>>;
  /** Epoch ms saat terminal aktif; order yang dibuat sebelum ini dianggap lama. */
  baselineAt: number;
}

export const createIncomingOrderTracker = (baselineAt = Date.now()): IncomingOrderTracker => ({
  knownQty: new Map<string, number>(),
  notifiedQty: new Map<string, number>(),
  seenItemIds: new Map<string, Set<string>>(),
  baselineAt,
});

export const isCustomerOrderSource = (source?: string | null): boolean => (
  source === 'SELF_ORDER' || source === 'MERCHANT_API'
);

export const incomingOrderQty = (order: Pick<IncomingOrderSnapshot, 'items'>): number => (
  (order.items || []).reduce((sum, item) => sum + Math.max(0, Number(item?.quantity) || 0), 0)
);

interface AcceptanceState {
  source?: string | null;
  status?: string | null;
  paymentStatus?: string | null;
  isAccepted?: boolean;
  updatedAt?: string | null;
}

/** Self-order yang masih ditunggu pelanggan: belum diterima, dimasak, atau dibayar. */
export const needsStaffAcceptance = (order: AcceptanceState): boolean => (
  order.source === 'SELF_ORDER' && order.status === 'NEW' && !order.isAccepted && order.paymentStatus !== 'PAID'
);

/**
 * Apakah pesanan di daftar "belum diterima" sudah ditangani, dari perangkat mana pun?
 * Salinan order yang lebih lama dari catatannya diabaikan, supaya tambahan pelanggan
 * pada pesanan yang dulu sudah diterima tidak langsung hilang dari daftar.
 */
export const isIncomingSettled = (entry: { updatedAt?: string }, order: AcceptanceState): boolean => {
  if (entry.updatedAt && order.updatedAt && order.updatedAt < entry.updatedAt) return false;
  return order.status !== 'NEW' || Boolean(order.isAccepted) || (order.source === 'SELF_ORDER' && order.paymentStatus === 'PAID');
};

export interface IncomingObservation<T extends IncomingOrderSnapshot> {
  /** Pesanan pelanggan baru / bertambah yang wajib memicu notifikasi & auto-cetak. */
  customerOrders: T[];
  /** Pesanan non-pelanggan (input kasir terminal lain) yang baru/bertambah. */
  otherNewOrders: T[];
  /** Untuk pesanan yang DITAMBAH pelanggan: ID item tambahannya saja. */
  addedItemIds: Map<string, Set<string>>;
}

export function observeIncomingOrders<T extends IncomingOrderSnapshot>(
  orders: T[],
  tracker: IncomingOrderTracker,
): IncomingObservation<T> {
  const customerOrders: T[] = [];
  const otherNewOrders: T[] = [];
  const addedItemIds = new Map<string, Set<string>>();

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

    const itemIds = (order.items || []).map((item) => String(item?.id || '')).filter(Boolean);
    const seenIds = tracker.seenItemIds.get(order.id);
    const newIds = seenIds ? itemIds.filter((id) => !seenIds.has(id)) : [];
    const keepsOldRows = newIds.length > 0 && newIds.length < itemIds.length;
    const rewrittenByStaff = newIds.length > 0 && newIds.length === itemIds.length;
    // Self-order selalu masuk dalam keadaan belum dibayar; yang sudah lunas
    // berarti sudah ditangani kasir.
    const settledSelfOrder = order.source === 'SELF_ORDER' && order.paymentStatus === 'PAID';
    // Kasir bisa mengurangi item sebelum pelanggan menambah, sehingga totalnya
    // tidak naik. Baris baru di samping baris lama tetap berarti tambahan.
    const appendedByCustomer = keepsOldRows
      && isCustomerOrderSource(order.source)
      && !settledSelfOrder
      && order.status !== 'CANCELLED';

    if (appendedByCustomer) {
      customerOrders.push(order);
      addedItemIds.set(order.id, new Set(newIds));
      tracker.notifiedQty.set(order.id, Math.max(notified, qty));
    } else if (eligible && qty > notified) {
      if (isCustomerOrderSource(order.source) && !rewrittenByStaff && !settledSelfOrder) {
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
    if (seenIds) itemIds.forEach((id) => seenIds.add(id));
    else if (itemIds.length) tracker.seenItemIds.set(order.id, new Set(itemIds));
  }

  return { customerOrders, otherNewOrders, addedItemIds };
}
