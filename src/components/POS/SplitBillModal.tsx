import React, { useRef, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import type { Order } from '../../types/pos';
import { previewSplit, type SplitSelection } from '../../utils/billSettlement';
import { formatOrderLabel } from '../../utils/orderNumber';
import { createRequestId } from '../../utils/requestId';

export interface SplitBillRequest {
  order: Order;
  requestId: string;
  items: Array<{ id: string; quantity: number }>;
  customerName: string;
}

interface SplitBillModalProps {
  order: Order;
  onClose: () => void;
  /** true = tagihan sudah terpisah. */
  onConfirm: (request: SplitBillRequest) => Promise<boolean>;
}

/** Pilih porsi yang pindah ke tagihan baru. Dapur tidak menerima pesanan ulang. */
export const SplitBillModal: React.FC<SplitBillModalProps> = ({ order, onClose, onConfirm }) => {
  const [selection, setSelection] = useState<SplitSelection>({});
  const [customerName, setCustomerName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Tetap sama selama jendela ini terbuka: ketukan ulang tidak membuat tagihan ketiga.
  const requestIdRef = useRef('');
  const isSubmittingRef = useRef(false);
  const preview = previewSplit(order, selection);
  const rupiah = (value: number) => `Rp ${value.toLocaleString('id-ID')}`;
  const setQuantity = (id: string, quantity: number, max: number) =>
    setSelection((current) => ({ ...current, [id]: Math.min(max, Math.max(0, quantity)) }));

  const submit = async () => {
    if (isSubmittingRef.current || !preview.isValid) return;
    isSubmittingRef.current = true;
    if (!requestIdRef.current) requestIdRef.current = createRequestId();
    setIsSubmitting(true);
    const done = await onConfirm({
      order,
      requestId: requestIdRef.current,
      customerName: customerName.trim(),
      items: order.items.filter((item) => selection[item.id] > 0).map((item) => ({ id: item.id, quantity: selection[item.id] })),
    }).catch(() => false);
    isSubmittingRef.current = false;
    if (done) onClose();
    else setIsSubmitting(false);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Pisah tagihan" className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-950/40 sm:items-center sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Pisah tagihan</h2>
            <p className="text-xs font-medium text-slate-600">{formatOrderLabel(order)} · {order.customerName || 'Guest'}. Pilih porsi untuk tagihan baru.</p>
          </div>
          <button type="button" onClick={onClose} disabled={isSubmitting} aria-label="Tutup" className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <ul className="divide-y divide-slate-100">
            {order.items.map((item) => {
              const picked = selection[item.id] || 0;
              const details = [...(item.selectedCondiments || []).flatMap((group) => group.options || []), item.notes].filter(Boolean).join(', ');
              return (
                <li key={item.id} className="flex items-center gap-3 py-2.5">
                  <button
                    type="button"
                    onClick={() => setQuantity(item.id, picked === item.quantity ? 0 : item.quantity, item.quantity)}
                    className="min-w-0 flex-1 cursor-pointer text-left"
                  >
                    <span className="block text-sm font-bold text-slate-900">{item.menuName}</span>
                    {details && <span className="line-clamp-1 block text-xs text-slate-600">{details}</span>}
                    <span className="block text-xs font-medium text-slate-600">{rupiah(item.price)} · {item.quantity} porsi</span>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" disabled={picked === 0} onClick={() => setQuantity(item.id, picked - 1, item.quantity)} aria-label={`Kurangi ${item.menuName}`} className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border border-slate-200 disabled:cursor-not-allowed disabled:opacity-35">
                      <Minus className="h-4 w-4" />
                    </button>
                    <span aria-live="polite" className={`w-8 text-center text-base font-bold ${picked ? 'text-emerald-800' : 'text-slate-500'}`}>{picked}</span>
                    <button type="button" disabled={picked >= item.quantity} onClick={() => setQuantity(item.id, picked + 1, item.quantity)} aria-label={`Tambah ${item.menuName}`} className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl border border-slate-200 disabled:cursor-not-allowed disabled:opacity-35">
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <label className="block text-xs font-bold text-slate-700">
            Nama tagihan baru (boleh kosong)
            <input value={customerName} maxLength={100} onChange={(event) => setCustomerName(event.target.value)} placeholder={order.customerName || 'Guest'} className="ui-input mt-1 w-full" />
          </label>
        </div>

        <div className="space-y-3 border-t border-slate-200 bg-slate-50 p-4 pb-[max(16px,env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-2 gap-3 text-sm">
            <p className="text-slate-600">Tagihan baru<strong className="block text-base text-emerald-800">{rupiah(preview.splitTotal)}</strong></p>
            <p className="text-slate-600">Sisa tagihan asal<strong className="block text-base text-slate-900">{rupiah(preview.remainingTotal)}</strong></p>
          </div>
          {preview.quantity > 0 && !preview.isValid && <p role="alert" className="text-xs font-bold text-amber-900">Sisakan minimal satu porsi di tagihan asal.</p>}
          <button type="button" disabled={!preview.isValid || isSubmitting} onClick={() => void submit()} className="ui-button ui-button-primary min-h-12 w-full text-sm">
            {isSubmitting ? 'Memisahkan...' : preview.quantity ? `Pisahkan ${preview.quantity} porsi` : 'Pilih porsi dulu'}
          </button>
        </div>
      </div>
    </div>
  );
};
