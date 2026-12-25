import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BellRing, Check, Loader2, X } from 'lucide-react';
import {
  listOpenServiceRequests,
  resolveServiceRequest,
  SERVICE_REQUEST_LABEL,
  type TableServiceRequest,
} from '../../services/serviceRequestService';
import { playSelfOrderAlertSound } from '../../utils/audioNotification';

/**
 * Lonceng "Panggilan meja" untuk kasir/pelayan.
 *
 * Pelanggan menekan Panggil Kasir / Minta Bill / Butuh Bantuan dari HP
 * (self-order). Backend + tabel `table_service_requests` sudah ada (migrasi
 * 066); komponen ini menutup celah UI: polling ringan, bunyi, toast, daftar
 * panggilan terbuka, dan tombol Selesai.
 */

interface Props {
  branchId: string;
  enabled: boolean;
  onShowToast?: (title: string, message: string) => void;
}

const POLL_MS = 12_000;

const ageLabel = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60_000));
  if (minutes < 1) return 'baru saja';
  if (minutes < 60) return `${minutes} mnt lalu`;
  return date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
};

export const TableServiceBell: React.FC<Props> = ({ branchId, enabled, onShowToast }) => {
  const [requests, setRequests] = useState<TableServiceRequest[]>([]);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const toastRef = useRef(onShowToast);
  useEffect(() => { toastRef.current = onShowToast; }, [onShowToast]);

  const poll = useCallback(async () => {
    if (!enabled || !branchId) return;
    try {
      const list = await listOpenServiceRequests(branchId);
      const fresh = list.filter((item) => !seenIdsRef.current.has(item.id));
      list.forEach((item) => seenIdsRef.current.add(item.id));
      if (initializedRef.current && fresh.length > 0) {
        const first = fresh[0];
        const label = SERVICE_REQUEST_LABEL[first.requestType] || 'Butuh bantuan';
        toastRef.current?.(
          fresh.length > 1 ? `${fresh.length} panggilan meja baru` : `Panggilan Meja ${first.tableNumber}`,
          first.note ? `${label} · ${first.note}` : label,
        );
        try { playSelfOrderAlertSound('Customer Order', false); } catch { /* audio terkunci */ }
      }
      initializedRef.current = true;
      setRequests(list);
    } catch {
      // Jaringan sesaat — siklus berikutnya menyusul; daftar terakhir dipertahankan.
    }
  }, [branchId, enabled]);

  useEffect(() => {
    if (!enabled) {
      initializedRef.current = false;
      setRequests([]);
      setOpen(false);
      return undefined;
    }
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void poll();
    }, POLL_MS);
    const onWake = () => { if (document.visibilityState === 'visible') void poll(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [enabled, poll]);

  const resolveRequest = async (request: TableServiceRequest) => {
    setBusyId(request.id);
    try {
      await resolveServiceRequest(branchId, request.id);
      setRequests((current) => current.filter((item) => item.id !== request.id));
      toastRef.current?.(`Panggilan Meja ${request.tableNumber} Selesai`, SERVICE_REQUEST_LABEL[request.requestType] || 'Ditandai selesai');
    } catch (error) {
      toastRef.current?.('Gagal Menandai Selesai', error instanceof Error ? error.message : 'Coba lagi.');
    } finally {
      setBusyId(null);
    }
  };

  if (!enabled) return null;
  const count = requests.length;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={count ? `${count} panggilan meja belum ditangani` : 'Panggilan meja'}
        className={`relative flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 transition active:scale-95 ${
          count
            ? 'border-amber-500 bg-amber-500 text-white shadow-[0_6px_18px_rgba(245,158,11,.32)]'
            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
        }`}
      >
        <BellRing className={`h-4 w-4 ${count ? 'hr-bell-ring' : ''}`} />
        <span className="hidden text-[12px] font-extrabold sm:inline">{count ? `${count} panggilan` : 'Panggilan'}</span>
        {count > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[9px] font-black text-white ring-2 ring-white sm:hidden">
            {count}
          </span>
        )}
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-[130] flex items-start justify-center p-3 sm:justify-end sm:p-4">
          <button
            type="button"
            aria-label="Tutup panggilan meja"
            onClick={() => setOpen(false)}
            className="absolute inset-0 bg-slate-950/35 backdrop-blur-[2px]"
          />
          <section
            role="dialog"
            aria-label="Panggilan meja"
            className="relative z-10 mt-12 flex max-h-[72vh] w-full max-w-sm flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:mt-14"
          >
            <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                <BellRing className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-[15px] font-extrabold text-slate-900">Panggilan meja</h2>
                <p className="text-[11.5px] font-medium text-slate-500">
                  {count ? `${count} meja menunggu kasir/pelayan` : 'Tidak ada panggilan terbuka'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {count === 0 ? (
                <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
                    <BellRing className="h-6 w-6" />
                  </span>
                  <p className="text-[13px] font-bold text-slate-800">Belum ada panggilan</p>
                  <p className="text-[12px] text-slate-500">Panggilan dari HP pelanggan (Panggil Kasir / Minta Bill / Bantuan) muncul di sini disertai bunyi.</p>
                </div>
              ) : requests.map((request) => (
                <div key={request.id} className="mb-2 flex items-start gap-3 rounded-2xl border border-amber-100 bg-amber-50/40 p-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-[13px] font-black text-white">
                    {request.tableNumber}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-extrabold text-slate-900">
                      Meja {request.tableNumber} · {SERVICE_REQUEST_LABEL[request.requestType] || 'Butuh bantuan'}
                    </p>
                    {request.note && <p className="mt-0.5 text-[12px] font-medium leading-snug text-slate-600">{request.note}</p>}
                    <p className="mt-1 text-[11px] font-medium text-slate-400">{ageLabel(request.createdAt)}</p>
                    <button
                      type="button"
                      disabled={busyId === request.id}
                      onClick={() => void resolveRequest(request)}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {busyId === request.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      Tandai selesai
                    </button>
                  </div>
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
