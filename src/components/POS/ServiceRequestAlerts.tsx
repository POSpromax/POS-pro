import React, { useEffect, useRef, useState } from 'react';
import { BellRing, Check } from 'lucide-react';
import { announceCustomerOrder } from '../../utils/audioNotification';
import {
  listOpenServiceRequests,
  resolveServiceRequest,
  SERVICE_REQUEST_LABEL,
  type TableServiceRequest,
} from '../../services/serviceRequestService';

interface Props {
  branchId: string;
  enabled: boolean;
  soundEnabled: boolean;
  soundPreset?: string;
  voiceEnabled: boolean;
}

const POLL_MS = 8000;

/**
 * Kartu panggilan meja di POS kasir. Polling ringan (1 query kecil / 8 detik,
 * berhenti saat tab tersembunyi). Panggilan BARU diumumkan bunyi + suara robot
 * ("Meja 5 minta bill"); kartu tetap tampil sampai kasir menekan Selesai.
 */
export const ServiceRequestAlerts: React.FC<Props> = ({ branchId, enabled, soundEnabled, soundPreset, voiceEnabled }) => {
  const [requests, setRequests] = useState<TableServiceRequest[]>([]);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!enabled || !branchId) return undefined;
    let stopped = false;
    seen.current = null;
    const tick = async () => {
      if (document.visibilityState === 'hidden') return;
      const list = await listOpenServiceRequests(branchId).catch(() => null);
      if (stopped || !list) return;
      const known = seen.current;
      const fresh = known ? list.filter((r) => !known.has(r.id)) : [];
      seen.current = new Set(list.map((r) => r.id));
      setRequests(list);
      if (fresh.length && soundEnabled) {
        const text = fresh.map((r) => `Meja ${r.tableNumber}, ${SERVICE_REQUEST_LABEL[r.requestType].toLowerCase()}.`).join(' ');
        announceCustomerOrder(text, soundPreset || 'Customer Order', voiceEnabled);
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [branchId, enabled, soundEnabled, soundPreset, voiceEnabled]);

  if (!enabled || requests.length === 0) return null;

  const resolve = async (id: string) => {
    setRequests((prev) => prev.filter((r) => r.id !== id));
    await resolveServiceRequest(branchId, id).catch(() => undefined);
  };

  return (
    <div className="fixed right-4 top-20 z-[70] flex w-72 flex-col gap-2" aria-live="assertive">
      {requests.slice(0, 5).map((r) => {
        const minutes = Math.max(0, Math.floor((Date.now() - new Date(r.createdAt).getTime()) / 60000));
        return (
          <div key={r.id} className="flex items-center gap-3 rounded-2xl border-2 border-amber-400 bg-amber-50 p-3 shadow-[0_14px_32px_rgba(245,158,11,.28)] animate-slideUp">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white">
              <BellRing className="h-5 w-5 animate-pulse" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-black leading-tight text-slate-900">Meja {r.tableNumber}</p>
              <p className="text-[11px] font-bold text-amber-800">{SERVICE_REQUEST_LABEL[r.requestType]}{minutes > 0 ? ` · ${minutes} mnt` : ''}</p>
              {r.note && <p className="truncate text-[11px] font-semibold text-slate-600">“{r.note}”</p>}
            </div>
            <button type="button" onClick={() => void resolve(r.id)}
              className="flex h-9 items-center gap-1 rounded-xl bg-slate-900 px-3 text-[11px] font-black text-white hover:bg-slate-800 cursor-pointer">
              <Check className="h-4 w-4" /> Selesai
            </button>
          </div>
        );
      })}
    </div>
  );
};
