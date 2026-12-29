import React, { useState } from 'react';
import type { MenuItem } from '../../types/pos';

interface MenuAvailabilityGridProps {
  /** Master menu: isAvailable di sini murni tanda habis dari kasir. */
  menuItems: MenuItem[];
  /** Menu yang bahan resepnya tidak cukup lagi menurut stok otomatis. */
  outOfStockIds: ReadonlySet<string>;
  onToggle: (menuId: string, isAvailable: boolean) => Promise<void> | void;
}

/** Ketuk menu: tersedia -> habis -> tersedia, walau stok otomatis masih menunjukkan sisa. */
export const MenuAvailabilityGrid: React.FC<MenuAvailabilityGridProps> = ({ menuItems, outOfStockIds, onToggle }) => {
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');

  const isOn = (item: MenuItem) => (item.id in pending ? pending[item.id] : item.isAvailable !== false);
  const query = search.trim().toLocaleLowerCase('id-ID');
  const shown = menuItems.filter((item) => !item.isManualPrice && (!query || item.name.toLocaleLowerCase('id-ID').includes(query)));
  // Yang habis dikumpulkan di atas supaya mudah dipulihkan. Memakai status server,
  // jadi kartu tidak berpindah tempat sebelum perubahannya tersimpan.
  const soldOut = shown.filter((item) => item.isAvailable === false);
  const sections: Array<[string, MenuItem[]]> = soldOut.length ? [['Sedang habis', soldOut]] : [];
  for (const category of new Set(shown.map((item) => item.category))) {
    const items = shown.filter((item) => item.category === category && item.isAvailable !== false);
    if (items.length) sections.push([category, items]);
  }

  const tap = async (item: MenuItem) => {
    if (item.id in pending) return;
    const next = !isOn(item);
    setPending((current) => ({ ...current, [item.id]: next }));
    try {
      await onToggle(item.id, next);
    } finally {
      setPending(({ [item.id]: _done, ...rest }) => rest);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-xs font-medium text-slate-600">
        Ketuk menu yang habis, walau stoknya masih tercatat. Menu itu tidak bisa dipesan di kasir maupun HP pelanggan. Angka stok tidak berubah.
      </p>
      <input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Cari menu"
        aria-label="Cari menu"
        className="ui-input w-full"
      />
      {sections.length === 0 && (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm font-semibold text-slate-600">
          {query ? 'Menu tidak ditemukan.' : 'Belum ada menu di cabang ini.'}
        </p>
      )}
      {sections.map(([title, items]) => (
        <section key={title} aria-label={title}>
          <h3 className="mb-2 text-xs font-bold text-slate-900">{title}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
            {items.map((item) => {
              const available = isOn(item);
              const noStock = available && outOfStockIds.has(item.id);
              const status = !available ? 'Habis' : noStock ? 'Stok bahan 0' : 'Tersedia';
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={!available}
                  aria-busy={item.id in pending}
                  aria-label={`${item.name}, ${status.toLocaleLowerCase('id-ID')}`}
                  onClick={() => void tap(item)}
                  className={`flex min-h-14 cursor-pointer flex-col items-center justify-center rounded-xl border px-2 py-1.5 text-center transition-colors active:scale-95 ${available
                    ? 'border-slate-200 bg-white text-slate-900 hover:bg-slate-50'
                    : 'border-amber-500 bg-amber-100 text-amber-950 hover:bg-amber-200'}`}
                >
                  <span className={`line-clamp-2 text-xs font-bold leading-tight ${available ? '' : 'line-through'}`}>{item.name}</span>
                  <span className={`mt-1 text-[11px] font-semibold leading-none ${!available ? '' : noStock ? 'text-rose-700' : 'text-emerald-700'}`}>{status}</span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {outOfStockIds.size > 0 && (
        <p className="text-xs font-medium text-slate-600">“Stok bahan 0” dipulihkan dengan menambah stok bahannya di Inventori.</p>
      )}
    </div>
  );
};
