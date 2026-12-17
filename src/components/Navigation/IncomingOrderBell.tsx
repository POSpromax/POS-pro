import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, ShoppingBag, Smartphone, X, CheckCheck } from 'lucide-react';

/**
 * Lonceng "Pesanan masuk" untuk kasir/POS. Berisi pesanan pelanggan (self-order
 * dari HP pelanggan dan merchant online) yang baru masuk dan belum ditangani.
 * Lonceng HR (izin, kasbon, tukar shift) terpisah dan hanya untuk peninjau HR.
 */
export interface IncomingOrderEntry {
  id: string;
  orderNumber: string;
  tableNumber?: string;
  customerName?: string;
  itemCount: number;
  total?: number;
  createdAt: string;
  channelLabel: string;
  seen: boolean;
}

interface Props {
  entries: IncomingOrderEntry[];
  flash: IncomingOrderEntry | null;
  onOpenOrder: (entry: IncomingOrderEntry) => void;
  onMarkAllSeen: () => void;
  onDismissFlash: () => void;
  /** Tandai semua sudah dilihat dari popup (menghentikan alarm berulang). */
  onFlashSeen?: () => void;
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

export const IncomingOrderBell: React.FC<Props> = ({ entries, flash, onOpenOrder, onMarkAllSeen, onDismissFlash, onFlashSeen, tone = 'light' }) => {
  const [open, setOpen] = useState(false);
  const unseen = entries.filter((entry) => !entry.seen).length;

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
        aria-label={unseen ? `${unseen} pesanan baru belum dilihat` : 'Pesanan masuk'}
        className={`relative flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 transition active:scale-95 ${
          unseen
            ? 'incoming-blink border-orange-500 bg-orange-500 text-white shadow-[0_6px_18px_rgba(249,115,22,.35)]'
            : tone === 'dark' ? 'border-white/15 bg-white/10 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <ShoppingBag className={`h-4 w-4 ${unseen ? 'hr-bell-ring' : ''}`} />
        <span className="text-[12px] font-extrabold">{unseen ? `${unseen} baru` : 'Pesanan'}</span>
      </button>

      {unseen > 0 && !open && createPortal(
        // Bingkai layar berkedip selama ada pesanan yang belum direspon.
        <div aria-hidden="true" className="incoming-edge pointer-events-none fixed inset-0 z-[119]" />,
        document.body,
      )}

      {flash && !open && createPortal(
        <div role="alert" className="incoming-flash hr-flash fixed inset-x-0 mx-auto top-[max(.75rem,env(safe-area-inset-top))] z-[120] w-[min(94vw,460px)] overflow-hidden rounded-2xl border-2 border-orange-500 bg-white shadow-[0_18px_40px_rgba(15,23,42,.28)]">
          <button type="button" onClick={() => openEntry(flash)} className="flex w-full items-center gap-3 p-3 text-left">
            <span className="incoming-blink flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-orange-500 text-white"><Smartphone className="h-6 w-6" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-extrabold uppercase tracking-wide text-orange-600">
                {unseen > 1 ? `${unseen} pesanan belum direspon` : `Pesanan baru · ${flash.channelLabel}`}
              </span>
              <span className="block truncate text-[17px] font-extrabold text-slate-900">{describe(flash)}</span>
              <span className="block truncate text-[13px] text-slate-500">{flash.orderNumber} · {flash.itemCount} item · {timeLabel(flash.createdAt)}</span>
            </span>
            <span className="shrink-0 rounded-full bg-orange-500 px-4 py-2 text-[13px] font-extrabold text-white">Buka</span>
          </button>
          {onFlashSeen && (
            <button type="button" onClick={onFlashSeen} className="flex w-full items-center justify-center gap-1.5 border-t border-orange-100 bg-orange-50 py-2 text-[12.5px] font-bold text-orange-700">
              <CheckCheck className="h-4 w-4" /> Sudah dilihat · hentikan bunyi
            </button>
          )}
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
                <p className="text-[12px] font-medium text-slate-500">{entries.length ? `${entries.length} pesanan pelanggan menunggu` : 'Tidak ada pesanan baru'}</p>
              </div>
              {unseen > 0 && (
                <button type="button" onClick={onMarkAllSeen} className="flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1.5 text-[12px] font-bold text-slate-700"><CheckCheck className="h-3.5 w-3.5" /> Sudah dilihat</button>
              )}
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
                <button key={entry.id} type="button" onClick={() => openEntry(entry)}
                  className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition hover:bg-slate-50 active:scale-[.99]">
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${entry.seen ? 'bg-slate-100 text-slate-500' : 'bg-orange-500 text-white'}`}><Smartphone className="h-4 w-4" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className={`truncate text-[14px] leading-snug ${entry.seen ? 'font-semibold text-slate-700' : 'font-extrabold text-slate-900'}`}>{describe(entry)}</span>
                      <span className="shrink-0 pt-0.5 text-[11px] font-medium text-slate-400">{timeLabel(entry.createdAt)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-[12.5px] text-slate-500">{entry.channelLabel} · {entry.orderNumber} · {entry.itemCount} item</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                </button>
              ))}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
