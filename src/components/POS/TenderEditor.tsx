import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { MAX_TENDERS, splitEvenly, tenderChange, tenderProblem, type Tender, type TenderMethod } from '../../utils/billSettlement';

const METHOD_LABELS: Array<[TenderMethod, string]> = [['CASH', 'Tunai'], ['QRIS', 'QRIS'], ['DEBIT', 'Debit']];
const parseAmount = (value: string) => Number(value.replace(/\D/g, '').slice(0, 10)) || 0;
const formatAmount = (value: number) => (value ? value.toLocaleString('id-ID') : '');

interface TenderEditorProps {
  total: number;
  tenders: Tender[];
  onChange: (tenders: Tender[]) => void;
}

/** Beberapa pembayaran untuk satu total: tunai + QRIS, atau dibagi per orang. */
export const TenderEditor: React.FC<TenderEditorProps> = ({ total, tenders, onChange }) => {
  const setAmount = (index: number, amount: number) => onChange(tenders.map((tender, i) => {
    if (i === index) return { ...tender, amount, paid: amount };
    // Dua baris: baris lain otomatis menjadi sisanya, jadi kasir cukup mengetik sekali.
    if (tenders.length === 2) {
      const rest = Math.max(0, total - amount);
      return { ...tender, amount: rest, paid: rest };
    }
    return tender;
  }));
  const patch = (index: number, changes: Partial<Tender>) =>
    onChange(tenders.map((tender, i) => (i === index ? { ...tender, ...changes } : tender)));
  const missing = Math.max(0, total - tenders.reduce((sum, tender) => sum + tender.amount, 0));
  const problem = tenderProblem(tenders, total);
  const change = tenderChange(tenders);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-[var(--text-secondary)]">Bagi rata</span>
        {[2, 3, 4, 5].map((people) => (
          <button
            key={people}
            type="button"
            onClick={() => onChange(splitEvenly(total, people).map((amount, index) => ({ method: tenders[index]?.method || 'CASH', amount, paid: amount })))}
            className="min-h-11 min-w-11 cursor-pointer rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] px-3 text-xs font-bold hover:bg-[var(--panel-border-light)]"
          >
            {people} orang
          </button>
        ))}
      </div>

      <ul className="space-y-2">
        {tenders.map((tender, index) => (
          <li key={index} className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label={`Metode pembayaran ${index + 1}`} className="grid min-w-[180px] flex-1 grid-cols-3 gap-1 rounded-xl bg-[var(--surface-secondary)] p-1">
                {METHOD_LABELS.map(([method, label]) => (
                  <button
                    key={method}
                    type="button"
                    aria-pressed={tender.method === method}
                    onClick={() => patch(index, { method, paid: tender.amount })}
                    className={`min-h-11 cursor-pointer rounded-lg text-xs font-bold ${tender.method === method ? 'bg-emerald-700 text-white' : 'text-[var(--text-secondary)] hover:bg-white'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="relative min-w-[130px] flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-[var(--text-tertiary)]">Rp</span>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={`Jumlah pembayaran ${index + 1}`}
                  value={formatAmount(tender.amount)}
                  placeholder="0"
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setAmount(index, parseAmount(event.target.value))}
                  className="ui-input w-full !pl-10 text-base font-bold"
                />
              </label>
              {tenders.length > 1 && (
                <button
                  type="button"
                  aria-label={`Hapus pembayaran ${index + 1}`}
                  onClick={() => onChange(tenders.filter((_, i) => i !== index))}
                  className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
            {tender.method === 'CASH' && tender.amount > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
                <label className="flex items-center gap-2">
                  Uang diterima
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label={`Uang diterima ${index + 1}`}
                    value={formatAmount(tender.paid)}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => patch(index, { paid: parseAmount(event.target.value) })}
                    className="ui-input w-32 text-sm font-bold"
                  />
                </label>
                {tender.paid > tender.amount && <span className="font-bold text-emerald-800">Kembali Rp {(tender.paid - tender.amount).toLocaleString('id-ID')}</span>}
              </div>
            )}
          </li>
        ))}
      </ul>

      {tenders.length < MAX_TENDERS && (
        <button
          type="button"
          onClick={() => onChange([...tenders, { method: 'QRIS', amount: missing, paid: missing }])}
          className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--panel-border-strong)] text-xs font-bold text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)]"
        >
          <Plus className="h-4 w-4" /> Tambah pembayaran
        </button>
      )}

      <p role="status" className={`rounded-xl px-3 py-2.5 text-[13px] font-bold ${problem ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900'}`}>
        {problem || (change > 0 ? `Jumlahnya pas. Total kembalian Rp ${change.toLocaleString('id-ID')}` : 'Jumlahnya pas.')}
      </p>
    </div>
  );
};
