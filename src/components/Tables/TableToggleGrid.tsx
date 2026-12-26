import React, { useState } from 'react';
import type { Order, RestaurantTable } from '../../types/pos';
import { getTablePresentation } from '../../utils/tablePresentation';

interface TableToggleGridProps {
  tables: RestaurantTable[];
  /** Untuk menampilkan isi bill saat meja merah diketuk. */
  orders?: Order[];
  /** Mengembalikan setelah server menjawab; galat ditampilkan oleh pemanggil. */
  onToggle: (tableId: string, enabled: boolean) => Promise<void> | void;
}

const TILE_CLASS = {
  READY: 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700',
  OCCUPIED: 'border-rose-600 bg-rose-600 text-white hover:bg-rose-700',
  RESERVED: 'border-violet-300 bg-violet-50 text-violet-800 hover:bg-violet-100',
  OFF: 'border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200',
} as const;
const TILE_LABEL = { READY: 'Aktif', OCCUPIED: 'Terisi', RESERVED: 'Dipesan', OFF: 'Mati' } as const;

const normalizeNumber = (value?: string) => String(value || '').trim().replace(/^0+(?=\d)/, '');

/** Ketuk nomor meja: abu -> hijau, hijau -> abu. Merah punya bill dan tidak bisa dimatikan. */
export const TableToggleGrid: React.FC<TableToggleGridProps> = ({ tables, orders = [], onToggle }) => {
  // Warna langsung berubah saat diketuk; kembali sendiri bila server menolak.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [openBillId, setOpenBillId] = useState('');

  const sorted = [...tables].sort((a, b) => a.number.localeCompare(b.number, 'id', { numeric: true, sensitivity: 'base' }));
  const stateOf = (table: RestaurantTable) => {
    if (table.id in pending) return pending[table.id] ? 'READY' as const : 'OFF' as const;
    return getTablePresentation(table).state;
  };
  const counts = { OFF: 0, READY: 0, OCCUPIED: 0, RESERVED: 0 };
  sorted.forEach((table) => { counts[stateOf(table)] += 1; });

  const tap = async (table: RestaurantTable) => {
    if (table.id in pending) return;
    if (table.activeOrderId) {
      setOpenBillId((current) => (current === table.id ? '' : table.id));
      return;
    }
    // "Terisi" tanpa bill (ditandai manual) cukup diketuk untuk dimatikan.
    const enabled = !['READY', 'OCCUPIED'].includes(getTablePresentation(table).state);
    setOpenBillId('');
    setPending((current) => ({ ...current, [table.id]: enabled }));
    try {
      await onToggle(table.id, enabled);
    } finally {
      setPending(({ [table.id]: _done, ...rest }) => rest);
    }
  };

  const billTable = sorted.find((table) => table.id === openBillId && table.activeOrderId);
  const bill = billTable && (orders.find((order) => order.id === billTable.activeOrderId)
    || orders.find((order) => order.paymentStatus !== 'PAID' && order.status !== 'CANCELLED' && normalizeNumber(order.tableNumber) === normalizeNumber(billTable.number)));

  return (
    <div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(68px,1fr))] gap-2">
        {sorted.map((table) => {
          const state = stateOf(table);
          return (
            <button
              key={table.id}
              type="button"
              aria-pressed={state === 'READY'}
              aria-busy={table.id in pending}
              aria-label={`Meja ${table.number}, ${TILE_LABEL[state].toLowerCase()}`}
              onClick={() => void tap(table)}
              className={`flex h-16 cursor-pointer flex-col items-center justify-center rounded-xl border transition-colors active:scale-95 ${TILE_CLASS[state]}`}
            >
              <span className="max-w-full truncate px-1 text-xl font-bold leading-none">{normalizeNumber(table.number)}</span>
              <span className="mt-1 text-[11px] font-semibold leading-none">{TILE_LABEL[state]}</span>
            </button>
          );
        })}
      </div>

      {billTable && (
        <p role="status" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-800">
          Meja {normalizeNumber(billTable.number)}
          {bill ? `: ${bill.customerName || 'Tamu'}, Rp ${Number(bill.total || 0).toLocaleString('id-ID')}, belum bayar.` : ' masih punya tagihan.'}
          {' '}Mati otomatis setelah dibayar.
        </p>
      )}

      <p className="mt-3 text-xs font-medium text-slate-600">
        {counts.READY} aktif, {counts.OCCUPIED} terisi, {counts.OFF} mati{counts.RESERVED ? `, ${counts.RESERVED} dipesan` : ''}. Ketuk nomor untuk mengaktifkan atau mematikan.
      </p>
    </div>
  );
};
