import React, { useState } from 'react';
import type { CondimentGroup } from '../../types/pos';
import { countUnavailableOptions } from '../../utils/condimentUtils';

interface ToppingAvailabilityGridProps {
  groups: CondimentGroup[];
  /** Mengembalikan setelah server menjawab; galat ditampilkan oleh pemanggil. */
  onToggle: (groupId: string, optionId: string, isAvailable: boolean) => Promise<void> | void;
  onRestoreAll: () => Promise<void> | void;
}

/** Ketuk topping: tersedia -> habis -> tersedia. Berlaku untuk kasir dan self-order cabang ini. */
export const ToppingAvailabilityGrid: React.FC<ToppingAvailabilityGridProps> = ({ groups, onToggle, onRestoreAll }) => {
  // Status langsung berubah saat diketuk; kembali sendiri bila server menolak.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [isRestoring, setIsRestoring] = useState(false);

  // Isian dan tambahan (boleh pilih banyak) paling sering habis, lalu kuah, baru
  // pilihan tunggal lain seperti dingin/panas. Urutan di dalamnya tetap.
  const rank = (group: CondimentGroup) => {
    if (group.selfOrderRole === 'BROTH' || group.name.toUpperCase().includes('KUAH')) return 1;
    return group.mode === 'PAKET' || Number(group.maxSelect || 0) === 1 ? 2 : 0;
  };
  const shownGroups = groups
    .filter((group) => group.isActive !== false && group.options.length > 0)
    .sort((a, b) => rank(a) - rank(b));
  const unavailableCount = countUnavailableOptions(shownGroups);

  const tap = async (groupId: string, optionId: string, isAvailable: boolean) => {
    if (optionId in pending || isRestoring) return;
    setPending((current) => ({ ...current, [optionId]: isAvailable }));
    try {
      await onToggle(groupId, optionId, isAvailable);
    } finally {
      setPending(({ [optionId]: _done, ...rest }) => rest);
    }
  };

  const restoreAll = async () => {
    setIsRestoring(true);
    try {
      await onRestoreAll();
    } finally {
      setIsRestoring(false);
    }
  };

  if (!shownGroups.length) {
    return (
      <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm font-semibold text-slate-600">
        Belum ada topping di cabang ini. Tambahkan dari Pengaturan.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs font-medium text-slate-600">
        Ketuk yang habis. Pilihan itu tidak bisa dipesan di kasir maupun HP pelanggan, dan keluar dari racikan cepat.
      </p>

      {shownGroups.map((group) => (
        <section key={group.id} aria-label={group.name}>
          <h3 className="mb-2 text-xs font-bold text-slate-900">{group.name}</h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2">
            {group.options.map((option) => {
              const available = option.id in pending ? pending[option.id] : option.isAvailable !== false;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={!available}
                  aria-busy={option.id in pending}
                  aria-label={`${option.name}, ${available ? 'tersedia' : 'habis'}`}
                  onClick={() => void tap(group.id, option.id, !available)}
                  className={`flex min-h-14 cursor-pointer flex-col items-center justify-center rounded-xl border px-2 py-1.5 text-center transition-colors active:scale-95 ${available
                    ? 'border-slate-200 bg-white text-slate-900 hover:bg-slate-50'
                    : 'border-amber-500 bg-amber-100 text-amber-950 hover:bg-amber-200'}`}
                >
                  <span className={`line-clamp-2 text-xs font-bold leading-tight ${available ? '' : 'line-through'}`}>{option.name}</span>
                  <span className={`mt-1 text-[11px] font-semibold leading-none ${available ? 'text-emerald-700' : ''}`}>{available ? 'Tersedia' : 'Habis'}</span>
                </button>
              );
            })}
          </div>
        </section>
      ))}

      {unavailableCount > 0 && (
        <button
          type="button"
          disabled={isRestoring}
          onClick={() => void restoreAll()}
          className="min-h-11 w-full cursor-pointer rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
        >
          {isRestoring ? 'Menyimpan…' : `Semua tersedia lagi (${unavailableCount} habis)`}
        </button>
      )}
    </div>
  );
};
