import React, { useMemo, useState } from 'react';
import { X, Printer, QrCode, Download, Loader2 } from 'lucide-react';
import { downloadQrPoster } from '../../utils/qrPoster';
import type { Branch, RestaurantTable, RestaurantProfile } from '../../types/pos';
import { buildBranchSelfOrderUrl } from '../../utils/selfOrderUrl';
import { QrCodeCanvas } from './QrCodeCanvas';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  tables: RestaurantTable[];
  currentBranch: Branch;
  profile: RestaurantProfile;
  selfOrderBaseUrl?: string;
  tenantId?: string;
  publicOrderSlug?: string;
}

export const QrLabelPrintModal: React.FC<Props> = ({ isOpen, onClose, tables, currentBranch, profile, selfOrderBaseUrl, tenantId, publicOrderSlug }) => {
  const baseUrl = selfOrderBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');
  const [selectedTableNumber, setSelectedTableNumber] = useState<string>('ALL');
  const [downloading, setDownloading] = useState<string>('');
  const brandName = profile.name || currentBranch.name;
  const branchLabel = currentBranch.name && currentBranch.name !== brandName ? currentBranch.name : '';
  const downloadOne = async (number: string, url: string) => {
    setDownloading(number);
    try { await downloadQrPoster({ url, tableNumber: number, brandName, branchName: branchLabel }); }
    catch (error) { console.error('[QR] unduh gagal', error); }
    finally { setDownloading(''); }
  };
  const downloadAll = async () => {
    for (const label of labels) {
      // eslint-disable-next-line no-await-in-loop
      await downloadOne(label.number, label.url);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => window.setTimeout(resolve, 350));
    }
  };

  const availableTables = useMemo(
    () =>
      [...tables]
        .filter((t) => t.branchId === currentBranch.id)
        .sort((a, b) => a.number.localeCompare(b.number, 'id', { numeric: true })),
    [tables, currentBranch.id]
  );

  const labels = useMemo(
    () =>
      availableTables
        .filter((t) => selectedTableNumber === 'ALL' || t.number === selectedTableNumber)
        .map((t) => ({
          number: t.number,
          capacity: t.capacity,
          url: buildBranchSelfOrderUrl(baseUrl, currentBranch.id, tenantId, currentBranch.code, publicOrderSlug),
        })),
    [availableTables, selectedTableNumber, currentBranch.id, currentBranch.code, baseUrl, tenantId, publicOrderSlug],
  );

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-md sm:p-5">
      {/* Aturan cetak cetak presisi: sembunyikan UI app, tampilkan hanya area label. */}
      <style>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 10mm;
          }
          body * { visibility: hidden !important; }
          .qr-print-area, .qr-print-area * { visibility: visible !important; }
          .qr-print-area {
            position: absolute;
            inset: 0;
            margin: 0;
            padding: 0;
            background: white !important;
          }
          .qr-no-print { display: none !important; }
          .qr-print-grid {
            display: grid !important;
            grid-template-columns: repeat(2, 1fr) !important;
            gap: 16px !important;
          }
          .qr-label-card {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
            box-shadow: none !important;
            border: 1.5px solid #CBD5E1 !important;
          }
          .qr-print-area, .qr-print-area * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
      `}</style>

      <div className="relative flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header Control */}
        <div className="qr-no-print flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4 md:p-5 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-md">
              <QrCode className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-slate-900 md:text-xl">Desain Label QR Code Meja</h2>
              <p className="mt-0.5 text-xs font-medium text-slate-500">
                QR permanen per cabang. Pelanggan memilih meja yang sedang diaktifkan kasir.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Filter Meja */}
            <select
              value={selectedTableNumber}
              onChange={(e) => setSelectedTableNumber(e.target.value)}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 outline-none focus:border-emerald-500"
            >
              <option value="ALL">Semua Meja ({availableTables.length})</option>
              {availableTables.map((t) => (
                <option key={t.id} value={t.number}>
                  Meja {t.number}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void downloadAll()}
              disabled={labels.length === 0 || Boolean(downloading)}
              className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition-all hover:bg-slate-50 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              Unduh PNG HD
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              disabled={labels.length === 0}
              className="flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white shadow-md transition-all hover:bg-emerald-500 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              <Printer className="h-4 w-4" />
              Cetak Sekarang
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 text-slate-500 hover:bg-slate-200 cursor-pointer"
              aria-label="Tutup"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Print Preview & Printable Canvas Area */}
        <div className="qr-print-area flex-1 overflow-y-auto p-4 md:p-6 bg-slate-100/70 scrollbar-thin">
          {labels.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center text-slate-400">
              <QrCode className="mb-2 h-10 w-10 text-slate-300" />
              <p className="text-sm font-bold">Tidak ada label meja untuk ditampilkan</p>
            </div>
          ) : (
            <div className="qr-print-grid grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {labels.map((label) => (
                <div
                  key={label.number}
                  className="qr-label-card relative flex flex-col overflow-hidden rounded-[28px] border border-slate-200 bg-white text-center shadow-[0_18px_40px_rgba(15,23,42,.12)]"
                >
                  <div className="relative overflow-hidden px-5 pb-5 pt-5 text-white" style={{ background: '#EE5509' }}>
                    <span aria-hidden="true" className="absolute -right-10 -top-12 h-32 w-32 rounded-full bg-white/15" />
                    <span aria-hidden="true" className="absolute -bottom-10 -left-6 h-20 w-20 rounded-full bg-white/10" />
                    <p className="relative line-clamp-1 text-[22px] font-black leading-tight">{brandName}</p>
                    {branchLabel && <p className="relative mt-0.5 line-clamp-1 text-[12px] font-semibold text-white/90">{branchLabel}</p>}
                    <p className="relative mt-1 text-[10.5px] font-extrabold tracking-[0.18em]">SCAN · PESAN · NIKMATI</p>
                  </div>

                  <div className="relative z-10 -mt-3 flex justify-center px-5">
                    <div className="rounded-[22px] border border-slate-200 bg-white p-3.5 shadow-[0_10px_24px_rgba(15,23,42,.10)]">
                      <QrCodeCanvas value={label.url} size={188} />
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col items-center gap-3 px-5 pb-5 pt-4">
                    <div className="rounded-full bg-slate-900 px-7 py-2 text-[22px] font-black tracking-wide text-white">MEJA {label.number}</div>
                    <ol className="grid w-full grid-cols-3 gap-1.5">
                      {['Scan QR', 'Pilih menu', 'Kirim pesanan'].map((step, index) => (
                        <li key={step} className="flex flex-col items-center gap-1">
                          <span className="flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-black text-white" style={{ background: '#EE5509' }}>{index + 1}</span>
                          <span className="text-[11.5px] font-bold leading-tight text-slate-800">{step}</span>
                        </li>
                      ))}
                    </ol>
                    <p className="max-w-full truncate font-mono text-[10.5px] font-semibold text-slate-500" title={label.url}>
                      {label.url.replace(/^https?:\/\//, '')}
                    </p>
                    <button
                      type="button"
                      onClick={() => void downloadOne(label.number, label.url)}
                      disabled={Boolean(downloading)}
                      className="qr-no-print flex items-center gap-1.5 rounded-full border border-slate-200 px-3.5 py-1.5 text-[12px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {downloading === label.number ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                      PNG HD meja {label.number}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

