import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { CondimentGroup, MenuItem, Order, RestaurantTable } from '../../types/pos';
import { countUnavailableOptions } from '../../utils/condimentUtils';
import { MenuAvailabilityGrid } from '../POS/MenuAvailabilityGrid';
import { ToppingAvailabilityGrid } from '../POS/ToppingAvailabilityGrid';
import { TableToggleGrid } from '../Tables/TableToggleGrid';

interface CustomerTableManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  tables: RestaurantTable[];
  orders?: Order[];
  targetTableNumbers?: string[];
  onEnsureTables?: (tableNumbers: string[]) => void | Promise<void>;
  onToggleTableSelfOrder: (tableId: string, enabled: boolean) => Promise<void> | void;
  onToggleAllTables: (enabled: boolean) => void;
  /** Tab Topping hanya tampil bila pemanggil menyediakan kedua aksinya (halaman kasir). */
  condimentGroups?: CondimentGroup[];
  onToggleOptionAvailable?: (groupId: string, optionId: string, isAvailable: boolean) => Promise<void> | void;
  onRestoreAllOptions?: () => Promise<void> | void;
  menuItems?: MenuItem[];
  outOfStockMenuIds?: ReadonlySet<string>;
  onToggleMenuAvailable?: (menuId: string, isAvailable: boolean) => Promise<void> | void;
  initialTab?: AvailabilityTab;
}

export type AvailabilityTab = 'TABLES' | 'MENU' | 'TOPPINGS';
const NO_IDS: ReadonlySet<string> = new Set();

const normalizeTableNumber = (value: string) =>
  String(value || '').trim().replace(/^0+(?=\d)/, '');

const normalizeTableNumbers = (values?: string[]) => {
  const seen = new Set<string>();
  return (values || [])
    .map(normalizeTableNumber)
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .sort((a, b) => a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' }));
};

export const CustomerTableManagementModal: React.FC<CustomerTableManagementModalProps> = ({
  isOpen,
  onClose,
  tables,
  orders,
  targetTableNumbers,
  onEnsureTables,
  onToggleTableSelfOrder,
  onToggleAllTables,
  condimentGroups = [],
  onToggleOptionAvailable,
  onRestoreAllOptions,
  menuItems = [],
  outOfStockMenuIds = NO_IDS,
  onToggleMenuAvailable,
  initialTab = 'TABLES',
}) => {
  const [tab, setTab] = useState<AvailabilityTab>(initialTab);
  useEffect(() => { if (isOpen) setTab(initialTab); }, [isOpen, initialTab]);
  if (!isOpen) return null;

  const sortedTables = [...tables].sort((a, b) =>
    String(a.number).localeCompare(String(b.number), 'id', { numeric: true, sensitivity: 'base' }),
  );
  const actualNumberSet = new Set(sortedTables.map((table) => normalizeTableNumber(table.number)));
  const configuredTargetNumbers = normalizeTableNumbers(targetTableNumbers);
  const effectiveTargetNumbers = configuredTargetNumbers.length
    ? configuredTargetNumbers
    : normalizeTableNumbers(sortedTables.map((table) => table.number));
  const missingTargetNumbers = effectiveTargetNumbers.filter((number) => !actualNumberSet.has(number));

  const tabs: Array<{ key: AvailabilityTab; label: string; soldOut: number }> = [
    { key: 'TABLES', label: 'Meja', soldOut: 0 },
    ...(onToggleMenuAvailable ? [{ key: 'MENU' as const, label: 'Menu', soldOut: menuItems.filter((item) => item.isAvailable === false).length }] : []),
    ...(onToggleOptionAvailable && onRestoreAllOptions ? [{ key: 'TOPPINGS' as const, label: 'Topping', soldOut: countUnavailableOptions(condimentGroups) }] : []),
  ];

  const requestReconcile = () => {
    if (!onEnsureTables || !effectiveTargetNumbers.length) return;
    void Promise.resolve(onEnsureTables(effectiveTargetNumbers));
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/25 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-white/80 bg-white shadow-[0_28px_90px_rgba(15,23,42,.28)] animate-in fade-in zoom-in-95 duration-200 font-sans sm:max-w-lg">
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-3 pt-5">
          {tabs.length === 1 ? <h2 className="text-lg font-bold text-slate-900">Meja</h2> : <div role="tablist" aria-label="Meja, menu, dan topping" className="flex min-w-0 flex-1 gap-1 rounded-xl bg-slate-100 p-1">
            {tabs.map(({ key, label, soldOut }) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-sm font-bold ${tab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
              >
                {label}
                {soldOut > 0 && (
                  <span aria-label={`${soldOut} habis`} className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-950">{soldOut}</span>
                )}
              </button>
            ))}
          </div>}
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto px-5 pb-5">
          {tab === 'MENU' && onToggleMenuAvailable && (
            <MenuAvailabilityGrid menuItems={menuItems} outOfStockIds={outOfStockMenuIds} onToggle={onToggleMenuAvailable} />
          )}

          {tab === 'TOPPINGS' && onToggleOptionAvailable && onRestoreAllOptions && (
            <ToppingAvailabilityGrid groups={condimentGroups} onToggle={onToggleOptionAvailable} onRestoreAll={onRestoreAllOptions} />
          )}

          {tab === 'TABLES' && missingTargetNumbers.length > 0 && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5">
              <p className="min-w-0 text-xs font-semibold text-amber-900">
                Meja {missingTargetNumbers.join(', ')} belum ada di database.
              </p>
              {onEnsureTables && (
                <button
                  type="button"
                  onClick={requestReconcile}
                  className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-amber-700 px-3 text-xs font-bold text-white hover:bg-amber-800"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Buat meja
                </button>
              )}
            </div>
          )}

          {tab === 'TABLES' && (sortedTables.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm font-semibold text-slate-600">
              Belum ada meja di cabang ini. Daftarkan dari Pengaturan.
            </p>
          ) : (
            <>
              <TableToggleGrid tables={sortedTables} orders={orders} onToggle={onToggleTableSelfOrder} />
              <button
                type="button"
                onClick={() => onToggleAllTables(false)}
                className="min-h-11 w-full cursor-pointer rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Matikan semua meja kosong
              </button>
            </>
          ))}
        </div>
      </div>
    </div>
  );
};
