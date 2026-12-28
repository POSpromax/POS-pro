import type { Order } from '../types/pos';

/** Tahap yang dilihat pelanggan setelah mengirim pesanan dari HP. */
export type SelfOrderStage = 'WAITING' | 'ACCEPTED' | 'COOKING' | 'READY' | 'CANCELLED';

export const SELF_ORDER_STAGE_LABELS = ['Terkirim', 'Diterima', 'Disiapkan', 'Siap'] as const;
const STAGE_INDEX: Record<SelfOrderStage, number> = { WAITING: 0, ACCEPTED: 1, COOKING: 2, READY: 3, CANCELLED: 0 };
export const selfOrderStageIndex = (stage: SelfOrderStage): number => STAGE_INDEX[stage];

type ProgressOrder = Pick<Order, 'status' | 'paymentStatus' | 'isAccepted'>;

export const resolveSelfOrderStage = (order?: ProgressOrder | null): SelfOrderStage => {
  if (!order) return 'WAITING';
  if (order.status === 'CANCELLED') return 'CANCELLED';
  if (order.status === 'READY' || order.status === 'COMPLETED') return 'READY';
  if (order.status === 'COOKING') return 'COOKING';
  // Sudah dibayar di kasir berarti kasir sudah menanganinya.
  return order.isAccepted || order.paymentStatus === 'PAID' ? 'ACCEPTED' : 'WAITING';
};

/**
 * Jeda cek status dari HP pelanggan. Rapat hanya selagi pelanggan menunggu
 * jawaban kasir, lalu melonggar supaya server tidak terbebani. null = berhenti.
 */
export const selfOrderPollDelay = (stage: SelfOrderStage, isPaid: boolean, waitedMs: number): number | null => {
  if (stage === 'CANCELLED' || (stage === 'READY' && isPaid)) return null;
  if (stage === 'WAITING') return waitedMs < 5 * 60_000 ? 5_000 : 12_000;
  if (isPaid || stage === 'READY') return 45_000;
  return 15_000;
};

/**
 * Pilih salinan order terbaru. Daftar order di HP pelanggan hanya diisi saat
 * mengirim, sehingga tanpa ini statusnya berhenti di langkah pertama.
 */
export const pickLatestOrder = (listed?: Order | null, polled?: Order | null): Order | null => {
  if (!listed || !polled || listed.id !== polled.id) return listed || polled || null;
  return (polled.updatedAt || '') >= (listed.updatedAt || '') ? polled : listed;
};
