import type { Order, OrderItem } from '../types/pos';
import { resolveSelfOrderStage } from './selfOrderProgress';

/**
 * Penunjuk "pesanan milik HP ini". Isinya hanya id pesanan dan izin tambah
 * pesanan; status, item, dan total selalu dibaca dari server.
 */
export interface SelfOrderDeviceSession {
  branchId: string;
  orderId: string;
  orderNumber: string;
  tableNumber: string;
  customerName: string;
  /** Izin menambah pesanan. Kosong = hanya boleh melihat status (sudah lunas). */
  sessionToken: string;
  savedAt: number;
}

/** Keranjang yang belum terkirim di tab ini. */
export interface SelfOrderDraft {
  cartItems: OrderItem[];
  tableNumber: string;
  customerName: string;
  orderNotes: string;
  isAddon: boolean;
  /** Kiriman yang belum mendapat jawaban server; dipakai ulang agar tidak dobel. */
  pending?: { fingerprint: string; order: Order };
  savedAt: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SESSION_PREFIX = 'omnipos_so_device_session_v1:';
const DRAFT_PREFIX = 'omnipos_so_draft_v1:';
export const SELF_ORDER_DEVICE_TTL_MS = 4 * 60 * 60 * 1000;
export const SELF_ORDER_DRAFT_TTL_MS = 60 * 60 * 1000;
/** Pesanan lunas yang tidak pernah ditandai selesai dapur berhenti dibuka otomatis. */
const PAID_AUTO_OPEN_MS = 60 * 60 * 1000;

// Mode privat atau penyimpanan penuh dapat melempar error; halaman tetap jalan.
const store = (kind: 'localStorage' | 'sessionStorage'): Store | null => {
  try { return typeof window === 'undefined' ? null : window[kind]; } catch { return null; }
};
const read = <T extends { savedAt: number }>(target: Store | null, key: string, ttl: number, now: number): T | null => {
  try {
    const parsed = JSON.parse(target?.getItem(key) || 'null') as T | null;
    if (!parsed) return null;
    if (now - Number(parsed.savedAt || 0) <= ttl) return parsed;
    target?.removeItem(key);
  } catch { /* data rusak dianggap tidak ada */ }
  return null;
};
const write = (target: Store | null, key: string, value: unknown) => {
  try { target?.setItem(key, JSON.stringify(value)); } catch { /* penyimpanan penuh */ }
};
const remove = (target: Store | null, key: string) => {
  try { target?.removeItem(key); } catch { /* abaikan */ }
};

export const readDeviceSession = (branchId?: string, now = Date.now(), target = store('localStorage')) => {
  if (!branchId) return null;
  const session = read<SelfOrderDeviceSession>(target, SESSION_PREFIX + branchId, SELF_ORDER_DEVICE_TTL_MS, now);
  return session?.orderId && session.tableNumber ? session : null;
};
export const writeDeviceSession = (session: SelfOrderDeviceSession, target = store('localStorage')) =>
  write(target, SESSION_PREFIX + session.branchId, session);
export const clearDeviceSession = (branchId: string, target = store('localStorage')) =>
  remove(target, SESSION_PREFIX + branchId);

export const readDraft = (branchId?: string, now = Date.now(), target = store('sessionStorage')) => {
  if (!branchId) return null;
  const draft = read<SelfOrderDraft>(target, DRAFT_PREFIX + branchId, SELF_ORDER_DRAFT_TTL_MS, now);
  return Array.isArray(draft?.cartItems) && draft.cartItems.length > 0 ? draft : null;
};
export const writeDraft = (branchId: string, draft: SelfOrderDraft, target = store('sessionStorage')) =>
  write(target, DRAFT_PREFIX + branchId, draft);
export const clearDraft = (branchId: string, target = store('sessionStorage')) =>
  remove(target, DRAFT_PREFIX + branchId);

/**
 * Setelah halaman dimuat ulang:
 * OPEN   = langsung buka layar status pesanan,
 * KEEP   = sudah selesai; cukup sediakan tombol "Lihat status" di halaman depan,
 * FORGET = pesanan tidak ada lagi di server.
 */
export const resolveRestoreAction = (
  order: Pick<Order, 'status' | 'paymentStatus' | 'isAccepted' | 'updatedAt'> | null,
  now = Date.now(),
): 'OPEN' | 'KEEP' | 'FORGET' => {
  if (!order) return 'FORGET';
  if (order.paymentStatus !== 'PAID') return 'OPEN';
  if (resolveSelfOrderStage(order) === 'READY') return 'KEEP';
  const updatedAt = Date.parse(order.updatedAt || '');
  return Number.isFinite(updatedAt) && now - updatedAt > PAID_AUTO_OPEN_MS ? 'KEEP' : 'OPEN';
};
