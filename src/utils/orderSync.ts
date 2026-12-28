import type { Order, OrderItem, OrderStatus } from '../types/pos';
import { summarizeOrderItemContent } from './orderItemIdentity';
import { resolveOrderMerchantChannel } from './merchantChannel';

const stampOf = (order: Order) => order.updatedAt || order.createdAt || '';

/** Versi terbaru menang; jawaban lambat tidak boleh memundurkan pesanan. */
export const pickNewerOrder = (existing: Order | undefined, incoming: Order): Order =>
  existing && stampOf(incoming) < stampOf(existing) ? existing : incoming;

export const upsertOrder = (current: Order[], incoming: Order): Order[] => {
  const existing = current.find((order) => order.id === incoming.id);
  const next = pickNewerOrder(existing, incoming);
  return existing ? current.map((order) => (order.id === incoming.id ? next : order)) : [next, ...current];
};

/**
 * Terapkan daftar penuh dari server tanpa menghapus yang lebih baru: selama
 * daftar itu di perjalanan, realtime bisa sudah membawa pesanan atau pembayaran.
 */
export const applyOrderSnapshot = (current: Order[], snapshot: Order[]): Order[] => {
  if (snapshot.length === 0) return [];
  const known = new Map(current.map((order) => [order.id, order] as [string, Order]));
  const ids = new Set(snapshot.map((order) => order.id));
  const branches = new Set(snapshot.map((order) => order.branchId));
  const newest = snapshot.reduce((latest, order) => (stampOf(order) > latest ? stampOf(order) : latest), '');
  const late = current.filter((order) => !ids.has(order.id) && branches.has(order.branchId) && stampOf(order) > newest);
  return [...late, ...snapshot.map((order) => pickNewerOrder(known.get(order.id), order))];
};

export const itemIdsOf = (items: OrderItem[] = []): string[] => items.map((item) => item.id);
export const sameItemIds = (left: string[] = [], right: string[] = []): boolean =>
  left.length === right.length && [...left].sort().join() === [...right].sort().join();
export const sameItemContent = (left: OrderItem[] = [], right: OrderItem[] = []): boolean =>
  JSON.stringify(summarizeOrderItemContent(left)) === JSON.stringify(summarizeOrderItemContent(right));

/** Isi pesanan di kasir berbeda dari yang tersimpan? */
export const hasUnsavedOrderChanges = (draft: Partial<Order>, saved: Order): boolean => {
  // condimentsEnabled (saklar Topping) SENGAJA tidak dibandingkan: itu preferensi
  // UI kasir, bukan isi pesanan. Kalau ikut dibandingkan, mematikan saklar Topping
  // membuat order tersimpan dianggap "berubah" → memicu re-submit + re-validasi
  // saat Bayar → pembayaran bisa terblokir. Bayar tidak boleh bergantung saklar.
  const comparable = (order: Partial<Order>) => JSON.stringify({
    customerName: order.customerName || 'Guest',
    tableNumber: order.tableNumber || '',
    type: order.type,
    merchantChannel: resolveOrderMerchantChannel(order as Order) || '',
    merchantOrderCode: order.merchantOrderCode || '',
    merchantGrossTotal: order.merchantGrossTotal || 0,
    items: summarizeOrderItemContent(order.items),
    subtotal: order.subtotal || 0,
    discount: order.discount || 0,
    discountType: order.discountType || 'NONE',
    tax: order.tax || 0,
    total: order.total || 0,
  });
  return comparable(draft) !== comparable(saved);
};

export type BillSync =
  | { kind: 'NONE' }
  /** Baris server berganti id, tetapi isinya sama dengan keranjang. */
  | { kind: 'REBASE' }
  /** Kasir belum mengubah apa pun: tampilkan isi terbaru. */
  | { kind: 'RELOAD'; added: OrderItem[] }
  /** Tamu hanya menambah: gabungkan ke keranjang tanpa membuang ubahan kasir. */
  | { kind: 'MERGE'; added: OrderItem[] }
  /** Diubah di dua tempat; kasir harus memuat ulang. */
  | { kind: 'CONFLICT' };

/** Bill sedang terbuka di kasir dan versi server berubah. */
export const resolveBillSync = (base: Order, cart: OrderItem[], isDirty: boolean, latest: Order): BillSync => {
  if (sameItemIds(itemIdsOf(base.items), itemIdsOf(latest.items))) return { kind: 'NONE' };
  if (sameItemContent(cart, latest.items)) return { kind: 'REBASE' };
  const baseIds = new Set(itemIdsOf(base.items));
  const added = latest.items.filter((item) => !baseIds.has(item.id));
  const kept = latest.items.filter((item) => baseIds.has(item.id));
  const additive = kept.length === base.items.length && sameItemContent(kept, base.items);
  const closed = latest.paymentStatus === 'PAID' || latest.status === 'CANCELLED';
  if (!isDirty || closed) return { kind: 'RELOAD', added: additive ? added : [] };
  return additive ? { kind: 'MERGE', added } : { kind: 'CONFLICT' };
};

/**
 * Tampilan sementara sebelum server menjawab; aturannya sama dengan RPC
 * set_kitchen_progress: pesanan baru selesai bila semua stasiun selesai.
 */
export const applyKitchenProgress = (order: Order, status: OrderStatus, itemIds?: string[]): Order => {
  if (status !== 'COOKING' && status !== 'READY' && status !== 'COMPLETED') return { ...order, status };
  const targets = itemIds?.length ? new Set(itemIds) : null;
  const wasDone = order.status === 'READY' || order.status === 'COMPLETED';
  const items = order.items.map((item) => {
    if (targets && !targets.has(item.id)) return item;
    if (status !== 'COOKING') return { ...item, status: 'DONE' as const };
    return item.status === 'DONE' && !wasDone ? item : { ...item, status: 'PREPARING' as const };
  });
  const unfinished = status !== 'COOKING' && items.some((item) => item.status !== 'DONE');
  return { ...order, items, status: unfinished ? (wasDone ? 'COOKING' : order.status) : status };
};

/** Judul notifikasi yang berarti gagal/perlu tindakan, supaya tidak tampil sebagai centang hijau. */
export const isFailureNotice = (title: string): boolean =>
  /\b(gagal|ditolak|belum|terkunci|tidak|berakhir|offline|habis|berubah|tutup|terpakai|error)\b/i.test(title);
