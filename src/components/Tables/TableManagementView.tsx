import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Printer, Smartphone } from 'lucide-react';
import { Order, RestaurantTable } from '../../types/pos';
import { buildBranchSelfOrderUrl } from '../../utils/selfOrderUrl';
import { QrCodeCanvas } from './QrCodeCanvas';
import { TableToggleGrid } from './TableToggleGrid';

interface TableManagementViewProps {
  tables: RestaurantTable[];
  orders?: Order[];
  branchId: string;
  branchCode?: string;
  publicOrderSlug?: string;
  tenantId?: string;
  branchName?: string;
  selfOrderBaseUrl?: string;
  onSelfOrderBaseUrlChange?: (baseUrl: string) => void | Promise<void>;
  onToggleTable: (tableId: string, enabled: boolean) => Promise<void> | void;
  onDisableAllTables: () => void;
  onOpenCustomerSelfOrderModal: (tableNumber: string) => void;
  onOpenQrPrint?: () => void;
}

export const TableManagementView: React.FC<TableManagementViewProps> = ({
  tables,
  orders,
  branchId,
  branchCode,
  publicOrderSlug,
  tenantId,
  branchName,
  selfOrderBaseUrl,
  onSelfOrderBaseUrlChange,
  onToggleTable,
  onDisableAllTables,
  onOpenCustomerSelfOrderModal,
  onOpenQrPrint,
}) => {
  const initialBaseUrl = selfOrderBaseUrl || (typeof window === 'undefined' ? 'http://localhost' : window.location.origin);
  const initialBranchUrl = buildBranchSelfOrderUrl(initialBaseUrl, branchId, tenantId, branchCode, publicOrderSlug);
  const [customBranchUrl, setCustomBranchUrl] = useState(initialBranchUrl);
  const [activeQrUrl, setActiveQrUrl] = useState(initialBranchUrl);
  const [copied, setCopied] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSavingUrl, setIsSavingUrl] = useState(false);
  const [urlSaveState, setUrlSaveState] = useState<'IDLE' | 'DIRTY' | 'SAVED'>('IDLE');

  useEffect(() => {
    const nextUrl = buildBranchSelfOrderUrl(
      selfOrderBaseUrl || window.location.origin,
      branchId,
      tenantId,
      branchCode,
      publicOrderSlug,
    );
    setCustomBranchUrl(nextUrl);
    setActiveQrUrl(nextUrl);
    setUrlSaveState('IDLE');
    setErrorMessage(null);
  }, [branchId, branchCode, publicOrderSlug, tenantId]);

  useEffect(() => {
    if (urlSaveState !== 'DIRTY' && !isSavingUrl) {
      const nextUrl = buildBranchSelfOrderUrl(
        selfOrderBaseUrl || window.location.origin,
        branchId,
        tenantId,
        branchCode,
        publicOrderSlug,
      );
      setCustomBranchUrl(nextUrl);
      setActiveQrUrl(nextUrl);
    }
  }, [selfOrderBaseUrl, urlSaveState, isSavingUrl, branchId, branchCode, publicOrderSlug, tenantId]);

  const saveBranchUrl = async (value: string) => {
    setIsSavingUrl(true);
    try {
      const parsed = new URL(value.trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL harus memakai http:// atau https://');
      const expectedUrl = buildBranchSelfOrderUrl(parsed.origin, branchId, tenantId, branchCode, publicOrderSlug);
      const expectedPath = new URL(expectedUrl).pathname.replace(/\/$/, '') || '/';
      const inputPath = parsed.pathname.replace(/\/$/, '') || '/';
      if (inputPath !== '/' && inputPath !== expectedPath) {
        throw new Error(`Path cabang ${branchCode || ''} harus ${expectedPath}`);
      }
      await onSelfOrderBaseUrlChange?.(parsed.origin);
      setCustomBranchUrl(expectedUrl);
      setActiveQrUrl(expectedUrl);
      setErrorMessage(null);
      setUrlSaveState('SAVED');
    } catch (error) {
      setErrorMessage(error instanceof Error
        ? `URL gagal disimpan: ${error.message}`
        : 'URL gagal disimpan. Gunakan URL lengkap seperti https://order-nama-outlet.com.');
      setUrlSaveState('DIRTY');
    } finally {
      setIsSavingUrl(false);
    }
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(activeQrUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  const simulatorTable = tables.find((table) => table.status === 'READY') || tables[0];

  return (
    <div className="ui-surface flex-1 overflow-y-auto p-4 font-sans text-[var(--text-primary)] md:p-5">
      <h1 className="text-xl font-bold tracking-tight">Meja{branchName ? ` ${branchName}` : ''}</h1>

      <div className="mt-4 grid max-w-5xl items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <section className="ui-card p-4" aria-label="Status meja">
          {tables.length === 0 ? (
            <p className="py-8 text-center text-sm font-semibold text-[var(--text-secondary)]">Belum ada meja di cabang ini. Daftarkan dari Pengaturan.</p>
          ) : (
            <>
              <TableToggleGrid tables={tables} orders={orders} onToggle={onToggleTable} />
              <button type="button" onClick={onDisableAllTables} className="ui-button ui-button-secondary mt-3 min-h-11 cursor-pointer px-4 text-xs">
                Matikan semua meja kosong
              </button>
            </>
          )}
        </section>

        <section className="ui-card p-4 text-center" aria-label="QR permanen cabang">
          <h2 className="text-sm font-bold">QR permanen</h2>
          <p className="mt-1 text-xs font-medium text-[var(--text-secondary)]">Sama untuk semua meja dan tidak berubah.</p>
          <div className="mx-auto mt-3 w-fit rounded-2xl border border-slate-200 bg-white p-3"><QrCodeCanvas value={activeQrUrl} size={148} /></div>

          <div className="mt-3 grid gap-2">
            {onOpenQrPrint && (
              <button type="button" onClick={onOpenQrPrint} className="ui-button ui-button-primary min-h-11 cursor-pointer gap-1.5 text-xs">
                <Printer className="h-4 w-4" /> Cetak atau unduh label
              </button>
            )}
            <div className="grid grid-cols-3 gap-2">
              <button type="button" onClick={() => void copyLink()} className="ui-button ui-button-secondary min-h-11 cursor-pointer gap-1 px-2 text-xs">
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Tersalin' : 'Salin'}
              </button>
              <a href={activeQrUrl} target="_blank" rel="noopener noreferrer" className="ui-button ui-button-secondary min-h-11 gap-1 px-2 text-xs">
                <ExternalLink className="h-3.5 w-3.5" /> Buka
              </a>
              <button type="button" disabled={!simulatorTable} onClick={() => onOpenCustomerSelfOrderModal(simulatorTable.number)} className="ui-button ui-button-secondary min-h-11 cursor-pointer gap-1 px-2 text-xs disabled:opacity-50">
                <Smartphone className="h-3.5 w-3.5" /> Coba
              </button>
            </div>
          </div>

          <details className="mt-3 text-left">
            <summary className="min-h-11 cursor-pointer py-3 text-xs font-semibold text-[var(--text-secondary)]">Ubah alamat QR</summary>
            <p className="mb-2 text-xs font-semibold text-[var(--accent-red)]">Label yang sudah dicetak bisa berhenti berfungsi bila alamat diganti.</p>
            <label htmlFor="branch-self-order-url" className="sr-only">Alamat QR cabang</label>
            <input
              id="branch-self-order-url"
              name="branchSelfOrderUrl"
              type="url"
              autoComplete="url"
              value={customBranchUrl}
              onChange={(event) => {
                setCustomBranchUrl(event.target.value);
                setUrlSaveState('DIRTY');
                setErrorMessage(null);
              }}
              className="ui-input w-full px-3 text-xs font-semibold"
            />
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setCustomBranchUrl(activeQrUrl);
                  setUrlSaveState('IDLE');
                  setErrorMessage(null);
                }}
                className="ui-button ui-button-secondary min-h-11 cursor-pointer text-xs"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isSavingUrl || urlSaveState !== 'DIRTY'}
                onClick={() => void saveBranchUrl(customBranchUrl)}
                className="ui-button ui-button-primary min-h-11 cursor-pointer text-xs disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSavingUrl ? 'Menyimpan…' : urlSaveState === 'SAVED' ? 'Tersimpan' : 'Simpan'}
              </button>
            </div>
            {errorMessage && <p role="alert" className="mt-2 text-xs font-bold text-[var(--accent-red)]">{errorMessage}</p>}
          </details>
        </section>
      </div>
    </div>
  );
};
