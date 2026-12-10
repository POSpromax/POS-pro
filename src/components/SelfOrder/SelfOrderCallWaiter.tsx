import React, { useEffect, useState } from 'react';
import { BellRing, Plus, ReceiptText, HelpCircle, X } from 'lucide-react';
import { sendTableServiceRequest, type ServiceRequestType } from '../../services/serviceRequestService';

interface Props {
  branchId: string;
  tableNumber: string;
  onToast: (title: string, message: string) => void;
}

const OPTIONS: Array<{ type: ServiceRequestType; label: string; hint: string; icon: React.ReactNode }> = [
  { type: 'ADD_ORDER', label: 'Tambah pesanan', hint: 'Pelayan datang mencatat', icon: <Plus className="h-5 w-5" /> },
  { type: 'BILL', label: 'Minta bill', hint: 'Siap membayar', icon: <ReceiptText className="h-5 w-5" /> },
  { type: 'CALL_WAITER', label: 'Panggil pelayan', hint: 'Sendok, saus, tisu, dll', icon: <BellRing className="h-5 w-5" /> },
  { type: 'OTHER', label: 'Bantuan lain', hint: 'Tulis catatan singkat', icon: <HelpCircle className="h-5 w-5" /> },
];
const COOLDOWN_S = 45;

/** Tombol mengambang "Panggil" + lembar pilihan. Ringan: tanpa library, animasi CSS GPU. */
export const SelfOrderCallWaiter: React.FC<Props> = ({ branchId, tableNumber, onToast }) => {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState<ServiceRequestType | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const send = async (type: ServiceRequestType) => {
    if (cooldown > 0 || sending) return;
    setSending(type);
    try {
      const res = await sendTableServiceRequest({ branchId, tableNumber, requestType: type, note: note.trim() || undefined });
      if ('vibrate' in navigator) navigator.vibrate?.([30, 40, 30]);
      onToast('Panggilan terkirim', res.message);
      setOpen(false);
      setNote('');
      setCooldown(COOLDOWN_S);
    } catch (error) {
      onToast('Panggilan gagal', error instanceof Error ? error.message : 'Coba lagi sebentar.');
    } finally {
      setSending(null);
    }
  };

  if (!tableNumber) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="so-island-enter fixed left-4 bottom-[calc(6.25rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-1.5 rounded-full bg-[#111215] px-3.5 py-2 text-[11px] font-black text-white shadow-[0_10px_26px_rgba(15,23,42,.28)] active:scale-95"
        aria-label="Panggil pelayan"
      >
        <span className={cooldown > 0 ? '' : 'so-pulse-ring rounded-full'}><BellRing className="h-4 w-4" /></span>
        {cooldown > 0 ? `Dipanggil · ${cooldown}s` : 'Panggil'}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 backdrop-blur-[2px]" onClick={() => setOpen(false)}>
          <div className="so-sheet-enter w-full max-w-md rounded-t-[1.75rem] bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-[var(--so-text-muted,#6b7280)]">Meja {tableNumber}</p>
                <h3 className="text-lg font-black text-[#111215]">Butuh apa?</h3>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100" aria-label="Tutup">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {OPTIONS.map((opt, i) => (
                <button key={opt.type} type="button" disabled={Boolean(sending) || cooldown > 0} onClick={() => void send(opt.type)}
                  className={`so-reveal-${Math.min(5, i + 1)} flex flex-col items-start gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-left transition active:scale-[.97] disabled:opacity-50`}>
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--so-brand,#ff6422)] text-white">{opt.icon}</span>
                  <span className="text-[13px] font-black leading-tight text-[#111215]">{sending === opt.type ? 'Mengirim…' : opt.label}</span>
                  <span className="text-[10px] font-semibold text-slate-500">{opt.hint}</span>
                </button>
              ))}
            </div>
            <input value={note} onChange={(e) => setNote(e.target.value.slice(0, 120))} placeholder="Catatan (opsional), mis. minta sambal"
              className="mt-3 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-[12px] font-semibold outline-none focus:border-[var(--so-brand,#ff6422)]" />
            {cooldown > 0 && <p className="mt-2 text-center text-[11px] font-bold text-slate-500">Kasir sudah menerima panggilan. Bisa panggil lagi dalam {cooldown} detik.</p>}
          </div>
        </div>
      )}
    </>
  );
};
