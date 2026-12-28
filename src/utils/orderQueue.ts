import type { Order, Shift } from '../types/pos';

const INVALID_TIMESTAMP = Number.MAX_SAFE_INTEGER;

const safeTimestamp = (value?: string) => {
  const timestamp = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : INVALID_TIMESTAMP;
};

/**
 * Canonical FIFO comparator used by POS Queue and Kitchen Monitor.
 * Oldest valid createdAt comes first. Ties are resolved deterministically so
 * two screens always render the same queue order.
 */
export function compareOrdersFifo(a: Order, b: Order): number {
  const aTime = safeTimestamp(a.createdAt);
  const bTime = safeTimestamp(b.createdAt);
  if (aTime !== bTime) return aTime - bTime;

  const byDailyNumber =
    (a.dailyNumber ?? Number.MAX_SAFE_INTEGER) -
    (b.dailyNumber ?? Number.MAX_SAFE_INTEGER);
  if (byDailyNumber !== 0) return byDailyNumber;

  return String(a.orderNumber || a.id).localeCompare(
    String(b.orderNumber || b.id),
    'id-ID',
    { numeric: true, sensitivity: 'base' },
  );
}

export const sortOrdersFifo = (orders: Order[]): Order[] =>
  [...orders].sort(compareOrdersFifo);

/**
 * History view is newest-first, but malformed/missing timestamps stay at the
 * end rather than jumping to the top of the list.
 */
export const sortOrdersNewestFirst = (orders: Order[]): Order[] =>
  [...orders].sort((a, b) => {
    const aTime = safeTimestamp(a.createdAt);
    const bTime = safeTimestamp(b.createdAt);
    if (aTime === INVALID_TIMESTAMP && bTime !== INVALID_TIMESTAMP) return 1;
    if (bTime === INVALID_TIMESTAMP && aTime !== INVALID_TIMESTAMP) return -1;
    if (aTime !== bTime) return bTime - aTime;
    return -compareOrdersFifo(a, b);
  });

export function buildFifoRankMap(orders: Order[]): Map<string, number> {
  return new Map(sortOrdersFifo(orders).map((order, index) => [order.id, index + 1]));
}

export function formatFifoRank(rank: number, total: number): string {
  const width = Math.max(2, String(Math.max(total, 1)).length);
  return String(rank).padStart(width, '0');
}

export const KDS_PAID_CARRYOVER_WINDOW_MS = 6 * 60 * 60 * 1000;

export const isOrderOperationallyClosed = (
  order: Pick<Order, 'status' | 'paymentStatus'>,
): boolean => order.status === 'CANCELLED' || order.paymentStatus === 'PAID';

/**
 * Shift tempat order dibukukan, sama dengan Riwayat Shift dan laporan: lunas
 * ikut shift pembayaran, batal ikut shift pembatalan. Shift pembuat hanya
 * cadangan; self-order tidak memilikinya (dibuat pelanggan, bukan kasir).
 */
export const shiftOfRecord = (
  order: Pick<Order, 'status' | 'paidShiftId' | 'completedShiftId' | 'createdShiftId' | 'shiftId'>,
): string | undefined => (order.status !== 'CANCELLED' && order.paidShiftId)
  || order.completedShiftId || order.createdShiftId || order.shiftId;

/** Riwayat kasir: yang terakhir dibayar/dibatalkan tampil paling atas. */
export const sortOrdersLatestActivity = (orders: Order[]): Order[] => {
  const activity = (order: Order) => {
    const stamp = safeTimestamp(order.updatedAt || order.createdAt);
    return stamp === INVALID_TIMESTAMP ? 0 : stamp;
  };
  return [...orders].sort((a, b) => activity(b) - activity(a) || -compareOrdersFifo(a, b));
};

export function selectCashierShiftOrders(
  branchOrders: readonly Order[],
  currentShift: Pick<Shift, 'id' | 'status'>,
): Order[] {
  if (currentShift.status !== 'OPEN') return [];
  return branchOrders.filter(
    (order) => !isOrderOperationallyClosed(order) || shiftOfRecord(order) === currentShift.id,
  );
}

/**
 * Kitchen Monitor (KDS) tidak boleh kehilangan tiket yang sedang dimasak
 * hanya karena kasir berganti shift setelah pesanan dibayar di awal (PAID)
 * atau masuk dari kanal Online Merchant.
 */
export function selectKitchenDisplayOrders(
  branchOrders: readonly Order[],
  currentShift: Pick<Shift, 'id' | 'status'>,
  nowMs = Date.now(),
): Order[] {
  const isShiftOpen = currentShift.status === 'OPEN';
  return branchOrders.filter((order) => {
    if (isShiftOpen && [order.createdShiftId || order.shiftId, order.completedShiftId].includes(currentShift.id)) {
      return true;
    }
    if (order.status === 'COMPLETED' || order.status === 'CANCELLED') {
      return false;
    }
    if (order.paymentStatus !== 'PAID') {
      return isShiftOpen;
    }
    const activityStamp = safeTimestamp(order.updatedAt || order.createdAt);
    return activityStamp !== INVALID_TIMESTAMP && nowMs - activityStamp <= KDS_PAID_CARRYOVER_WINDOW_MS;
  });
}