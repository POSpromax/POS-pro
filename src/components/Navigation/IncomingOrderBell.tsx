import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, LoaderCircle, ShoppingBag, Smartphone, X } from 'lucide-react';

/**
 * Lonceng "Pesanan masuk" untuk kasir/POS. Berisi pesanan pelanggan (self-order
 * dari HP pelanggan dan merchant online) yang belum DITERIMA petugas. Selama
 * masih ada di sini, layar pelanggan menampilkan "menunggu kasir menerima".
 * Lonceng HR (izin, kasbon, tukar shift) terpisah dan hanya untuk peninjau HR.
 */
export interface IncomingOrderEntry {
  id: string;
  branchId?: string;
  orderNumber: string;
  tableNumber?: string;
  customerName?: string;
  itemCount: number;
  itemSummary?: string;
  total?: number;
  createdAt: string;
  updatedAt?: string;
  channelLabel: string;
  /** Dibuka tetapi belum diterima: bunyi ditunda sampai waktu ini (epoch ms). */
  snoozedUntil?: number;
}

interface Props {
  entries: IncomingOrderEntry[];
  flash: IncomingOrderEntry | null;
  onOpenOrder: (entry: IncomingOrderEntry) => void;
  onAccept: (entry: IncomingOrderEntry) => void;
  acceptingIds: string[];
  onDismissFlash: () => void;
  tone?: 'light' | 'dark';
}

const timeLabel = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'baru saja';
  if (minutes < 60) return `${minutes} mnt lalu`;
  return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
};

const describe = (entry: IncomingOrderEntry) => {
  const table = entry.tableNumber && entry.tableNumber !== '-' ? `Meja ${entry.tableNumber}` : entry.channelLabel;
  const who = entry.customerName && entry.customerName !== 'Guest' ? ` · ${entry.customerName}` : '';
  return `${table}${who}`;
};

export const IncomingOrderBell: React.FC<Props> = ({ entries, flash, onOpenOrder, onAccept, acceptingIds, onDismissFlash, tone = 'light' }) => {
  const [open, setOpen] = useState(false);
  const pending = entries.length;

  const acceptButton = (entry: IncomingOrderEntry, className: string) => {
    const busy = acceptingIds.includes(entry.id);
    return (
      <button type="button" disabled={busy} aria-busy={busy} onClick={() => onAccept(entry)}
        aria-label={`Terima pesanan ${describe(entry)}`}
        className={`flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 font-extrabold text-white transition hover:bg-emerald-700 active:scale-[.98] disabled:opacity-60 ${className}`}>
        {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4 stroke-[3]" />} Terima
      </button>
    );
  };

  const openEntry = (entry: IncomingOrderEntry) => {
    setOpen(false);
    onDismissFlash();
    onOpenOrder(entry);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); onDismissFlash(); }}
        aria-label={pending ? `${pending} pesanan belum diterima` : 'Pesanan masuk'}
        className={`relative flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 transition active:scale-95 ${
          pending
            ? 'incoming-blink border-orange-500 bg-orange-500 text-white shadow-[0_6px_18px_rgba(249,115,22,.35)]'
            : tone === 'dark' ? 'border-white/15 bg-white/10 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <ShoppingBag className={`h-4 w-4 ${pending ? 'hr-bell-ring' : ''}`} />
        <span className="text-[12px] font-extrabold">{pending ? `${pending} baru` : 'Pesanan'}</span>
      </button>

      {pending > 0 && !open && createPortal(
        // Bingkai layar berkedip selama ada pesanan yang belum diterima.
        <div aria-hidden="true" className="incoming-edge pointer-events-none fixed inset-0 z-[119]" />,
        document.body,
      )}

      {flash && !open && createPortal(
        <div role="alert" className="incoming-flash hr-flash fixed inset-x-0 mx-auto top-[max(.75rem,env(safe-area-inset-top))] z-[120] w-[min(94vw,460px)] overflow-hidden rounded-2xl border-2 border-orange-500 bg-white shadow-[0_18px_40px_rgba(15,23,42,.28)]">
          <div className="flex w-full items-center gap-3 p-3 pb-2 text-left">
            <span className="incoming-blink flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-orange-500 text-white"><Smartphone className="h-6 w-6" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-extrabold uppercase tracking-wide text-orange-600">
                {pending > 1 ? `${pending} pesanan belum diterima` : `Pesanan baru · ${flash.channelLabel}`}
              </span>
              <span className="block truncate text-[17px] font-extrabold text-slate-900">{describe(flash)}</span>
              <span className="block text-[13px] text-slate-500">{flash.itemCount} item · {timeLabel(flash.createdAt)}</span>
            </span>
          </div>
          {flash.itemSummary && <p className="line-clamp-2 px-3 text-[13px] font-semibold leading-snug text-slate-700">{flash.itemSummary}</p>}
          <div className="grid grid-cols-[1fr_2fr] gap-2 p-3">
            <button type="button" onClick={() => openEntry(flash)} className="min-h-11 rounded-xl border border-slate-200 bg-white text-[14px] font-bold text-slate-700 transition hover:bg-slate-50 active:scale-[.98]">Lihat</button>
            {acceptButton(flash, 'min-h-11 text-[15px]')}
          </div>
        </div>,
        document.body,
      )}

      {open && createPortal(
        <div className="fixed inset-0 z-[130] flex items-end justify-center sm:items-start sm:justify-end sm:p-4">
          <button type="button" aria-label="Tutup" onClick={() => setOpen(false)} className="hr-scrim absolute inset-0 bg-slate-950/40 backdrop-blur-[2px]" />
          <section role="dialog" aria-label="Pesanan masuk" className="hr-sheet relative flex max-h-[calc(100%-3rem)] w-full flex-col overflow-hidden rounded-t-[1.5rem] bg-white shadow-2xl sm:mt-12 sm:max-h-[70vh] sm:w-[400px] sm:rounded-[1.5rem]">
            <span aria-hidden="true" className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-[16px] font-extrabold text-slate-900">Pesanan masuk</h2>
                <p className="text-[12px] font-medium text-slate-500">{pending ? `${pending} pelanggan menunggu diterima` : 'Tidak ada pesanan baru'}</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Tutup" className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700"><X className="h-4 w-4" /></button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 pb-[max(.75rem,env(safe-area-inset-bottom))]">
              {entries.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-orange-500"><ShoppingBag className="h-6 w-6" /></span>
                  <p className="text-[14px] font-bold text-slate-800">Belum ada pesanan baru</p>
                  <p className="text-[12.5px] text-slate-500">Pesanan dari HP pelanggan dan merchant online muncul di sini, disertai bunyi.</p>
                </div>
              ) : entries.map((entry) => (
                <div key={entry.id} className="flex items-center gap-2 rounded-2xl px-2 py-2">
                  <button type="button" onClick={() => openEntry(entry)} className="min-w-0 flex-1 rounded-xl px-1 py-1 text-left transition hover:bg-slate-50">
                    <span className="flex items-start justify-between gap-2">
                      <span className="truncate text-[14px] font-extrabold leading-snug text-slate-900">{describe(entry)}</span>
                      <span className="shrink-0 pt-0.5 text-[11px] font-medium text-slate-500">{timeLabel(entry.createdAt)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-[12.5px] text-slate-500">{entry.itemSummary || `${entry.itemCount} item`}</span>
                  </button>
                  {acceptButton(entry, 'min-h-11 shrink-0 px-3 text-[13px]')}
                </div>
              ))}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
