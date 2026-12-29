import React, { useEffect, useRef, useState } from 'react';
import { CreditCard, QrCode, Banknote, Printer, X, Check, Bike, Hash } from 'lucide-react';
import { Order, OnlineMerchantChannel, PaymentMethod, RestaurantProfile } from '../../types/pos';
import {
  formatPaymentMethodLabel,
  normalizeOnlineMerchantChannel,
  ONLINE_MERCHANT_CHANNELS,
  ONLINE_MERCHANT_META,
  resolveOrderMerchantChannel,
} from '../../utils/merchantChannel';

import { tenderProblem, type Tender } from '../../utils/billSettlement';
import { formatOrderLabel } from '../../utils/orderNumber';
import { createRequestId } from '../../utils/requestId';
import { TenderEditor } from './TenderEditor';

/** Bagi metode dan/atau gabung tagihan; dipakai bila satu metode untuk satu tagihan tidak cukup. */
export interface SettlementRequest {
  requestId: string;
  /** Tagihan lain yang ikut dibayar, dengan total yang tampil di layar. */
  joined: Array<{ id: string; expectedTotal: number }>;
  tenders: Tender[];
}

export interface MerchantPaymentDetails {
  merchantChannel?: OnlineMerchantChannel;
  merchantOrderCode?: string;
  merchantGrossTotal?: number;
}

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: Partial<Order> | null;
  profile: RestaurantProfile;
  onProcessPayment: (
    paymentMethod: PaymentMethod,
    cashPaid: number,
    shouldPrint: boolean,
    merchantDetails?: MerchantPaymentDetails,
  ) => void | Promise<void>;
  /** Tagihan aktif lain yang boleh digabung. */
  joinableOrders?: Order[];
  /** Tidak diisi = bagi metode dan gabung tagihan disembunyikan. */
  onProcessSettlement?: (request: SettlementRequest, shouldPrint: boolean) => void | Promise<void>;
}

export const PaymentModal: React.FC<PaymentModalProps> = ({
  isOpen,
  onClose,
  order,
  profile,
  onProcessPayment,
  joinableOrders = [],
  onProcessSettlement,
}) => {
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [cashPaid, setCashPaid] = useState<number>(order?.total || 0);
  const [merchantOrderCode, setMerchantOrderCode] = useState<string>('');
  const [merchantGrossInput, setMerchantGrossInput] = useState<string>('');
  // Mencegah klik ganda / double-submit selama pembayaran diproses async,
  // yang sebelumnya bisa membuat order terbayar dua kali (duplicate order).
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [tenders, setTenders] = useState<Tender[] | null>(null);
  const [joinedIds, setJoinedIds] = useState<string[]>([]);
  const [isJoinOpen, setIsJoinOpen] = useState(false);
  // Satu kunci per pembukaan layar: percobaan ulang tidak menagih dua kali.
  const settlementIdRef = useRef('');

  useEffect(() => {
    if (!isOpen) return;
    setTenders(null);
    setJoinedIds([]);
    setIsJoinOpen(false);
    settlementIdRef.current = createRequestId();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const presetMerchant = resolveOrderMerchantChannel(order as Pick<Order, 'merchantChannel' | 'paymentMethod'> | null);
    setPaymentMethod(presetMerchant || 'CASH');
    const baseTotal = order?.total || 0;
    setCashPaid(baseTotal);
    setMerchantOrderCode(order?.merchantOrderCode || '');
    setMerchantGrossInput(baseTotal > 0 ? String(baseTotal) : '');
    setIsSubmitting(false);
  }, [isOpen, order?.id, order?.total, order?.merchantChannel, order?.merchantOrderCode, order?.paymentMethod]);

  if (!isOpen || !order) return null;

  const activeMerchant = normalizeOnlineMerchantChannel(paymentMethod);
  const menuCalcTotal = Math.max(0, (order.subtotal || 0) - (order.discount || 0) + (order.tax || 0));
  const parsedMerchantGross = activeMerchant ? Math.floor(Number(merchantGrossInput) || 0) : 0;
  const joinedOrders = activeMerchant ? [] : joinableOrders.filter((bill) => joinedIds.includes(bill.id));
  const joinedTotal = joinedOrders.reduce((sum, bill) => sum + bill.total, 0);
  const totalAmount = activeMerchant
    ? (parsedMerchantGross > 0 ? parsedMerchantGross : (order.total || menuCalcTotal))
    : (order.total || 0) + joinedTotal;
  const isSplitPay = tenders !== null && !activeMerchant;
  const canSettle = Boolean(onProcessSettlement) && !activeMerchant;
  // Tagihan di meja yang sama paling mungkin digabung, jadi tampil lebih dulu.
  const sortedJoinable = [...joinableOrders].sort((a, b) =>
    Number(b.tableNumber === order.tableNumber && Boolean(order.tableNumber)) - Number(a.tableNumber === order.tableNumber && Boolean(order.tableNumber)));

  const toggleJoined = (bill: Order) => {
    const isJoined = joinedIds.includes(bill.id);
    const nextTotal = totalAmount + (isJoined ? -bill.total : bill.total);
    setJoinedIds(isJoined ? joinedIds.filter((id) => id !== bill.id) : [...joinedIds, bill.id]);
    setCashPaid(nextTotal);
    // Dua baris: baris kedua tetap menjadi sisanya setelah total berubah.
    if (tenders?.length === 2) {
      const rest = Math.max(0, nextTotal - tenders[0].amount);
      setTenders([tenders[0], { ...tenders[1], amount: rest, paid: rest }]);
    }
  };
  const changeAmount = Math.max(0, cashPaid - totalAmount);
  // Salah ketik nol berlebih (atau barcode terpindai ke kolom ini) tidak boleh tersimpan.
  const isCashUnreasonable = paymentMethod === 'CASH' && changeAmount > 1_000_000;
  const canProcessPayment = !isSubmitting && (isSplitPay
    ? !tenderProblem(tenders, totalAmount)
    : paymentMethod !== 'CASH' || (cashPaid >= totalAmount && !isCashUnreasonable));

  const handlePay = async (shouldPrint: boolean) => {
    if (isSubmitting || !canProcessPayment) return;
    setIsSubmitting(true);
    try {
      const effectivePaid = paymentMethod === 'CASH' ? cashPaid : totalAmount;
      if (onProcessSettlement && !activeMerchant && totalAmount > 0 && (isSplitPay || joinedOrders.length > 0)) {
        await onProcessSettlement({
          requestId: settlementIdRef.current,
          joined: joinedOrders.map((bill) => ({ id: bill.id, expectedTotal: bill.total })),
          tenders: isSplitPay ? tenders : [{ method: paymentMethod as Tender['method'], amount: totalAmount, paid: effectivePaid }],
        }, shouldPrint);
        return;
      }
      await onProcessPayment(
        paymentMethod,
        effectivePaid,
        shouldPrint,
        activeMerchant
          ? {
              merchantChannel: activeMerchant,
              merchantOrderCode: merchantOrderCode.trim() || undefined,
              merchantGrossTotal: totalAmount !== menuCalcTotal ? totalAmount : (order.merchantGrossTotal || undefined),
            }
          : { merchantChannel: undefined },
      );
    } finally {
      // Jika modal masih terbuka (pembayaran gagal), izinkan coba lagi.
      // Jika sukses, modal akan ditutup oleh parent sehingga state ini di-reset oleh effect di atas.
      setIsSubmitting(false);
    }
  };

  // Quick Nominals matching Image 5
  const nominals = [
    { label: 'PAS', value: totalAmount },
    { label: '20K', value: 20000 },
    { label: '50K', value: 50000 },
    { label: '100K', value: 100000 },
    { label: '150K', value: 150000 },
    { label: '200K', value: 200000 },
    { label: '250K', value: 250000 },
    { label: '500K', value: 500000 }
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-3 font-sans text-[var(--text-primary)] backdrop-blur-sm select-none">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/70 bg-[var(--surface-card)] shadow-2xl">
        {/* Top Header Banner */}
        <div className="relative shrink-0 border-b border-emerald-800 bg-gradient-to-r from-emerald-800 to-emerald-700 px-6 py-4 text-center text-white">
          <div className="mx-auto mb-1 flex h-9 w-9 items-center justify-center rounded-xl border border-white/20 bg-white/10">
            <CreditCard className="w-6 h-6 text-white" />
          </div>
          <h2 className="text-lg font-extrabold">
            {activeMerchant ? `Konfirmasi Order ${ONLINE_MERCHANT_META[activeMerchant].fullLabel}` : 'Konfirmasi Pembayaran'}
          </h2>
          <p className="my-0.5 text-2xl font-black text-amber-200">
            Rp {totalAmount.toLocaleString('id-ID')}
          </p>
          <p className="text-xs text-[var(--brand-300)] font-bold">
            {joinedOrders.length > 0 ? `${joinedOrders.length + 1} tagihan digabung • ` : ''}{order.items?.reduce((a, b) => a + b.quantity, 0) || 1} item • {order.customerName || 'Guest'} • {activeMerchant ? `Online ${ONLINE_MERCHANT_META[activeMerchant].shortLabel}${merchantOrderCode.trim() ? ` #${merchantOrderCode.trim()}` : ''}` : `Meja ${order.tableNumber || '-'}`}
          </p>

          <button
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Tutup"
            className="absolute top-3 right-3 p-2.5 text-white/80 hover:text-white hover:bg-white/20 rounded-full transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="grid grid-cols-1 gap-5 overflow-y-auto p-5 md:grid-cols-5">
          {/* Left Column: Payment Configuration (2 cols) */}
          <div className="space-y-4 md:col-span-3">
            {/* Payment Method Tabs */}
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--text-secondary)] uppercase tracking-wider">
                  METODE PEMBAYARAN
                </span>
                {canSettle && totalAmount > 0 && (
                  <button
                    type="button"
                    aria-pressed={isSplitPay}
                    onClick={() => {
                      setCashPaid(totalAmount);
                      setTenders(isSplitPay ? null : [
                        { method: 'CASH', amount: 0, paid: 0 },
                        { method: 'QRIS', amount: totalAmount, paid: totalAmount },
                      ]);
                    }}
                    className="min-h-11 cursor-pointer rounded-xl border border-emerald-700 px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
                  >
                    {isSplitPay ? 'Kembali ke satu metode' : 'Bagi pembayaran'}
                  </button>
                )}
              </div>
              {isSplitPay ? <TenderEditor total={totalAmount} tenders={tenders} onChange={setTenders} /> : <>
              <div className="grid grid-cols-3 gap-3">
                <button
                  onClick={() => {
                    setPaymentMethod('CASH');
                    setCashPaid(totalAmount);
                  }}
                  className={`p-3.5 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    paymentMethod === 'CASH'
                      ? 'bg-[var(--primary-soft)] border-[var(--primary)] ring-2 ring-[var(--primary)]/20 text-[var(--primary-hover)] font-bold'
                      : 'bg-[var(--surface-card)] border-[var(--panel-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)]'
                  }`}
                >
                  <Banknote className="w-6 h-6 text-[var(--primary-hover)]" />
                  <span className="text-xs font-bold">TUNAI (CASH)</span>
                </button>

                <button
                  onClick={() => {
                    setPaymentMethod('QRIS');
                    setCashPaid(totalAmount);
                  }}
                  className={`p-3.5 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    paymentMethod === 'QRIS'
                      ? 'bg-[var(--primary-soft)] border-[var(--primary)] ring-2 ring-[var(--primary)]/20 text-[var(--primary-hover)] font-bold'
                      : 'bg-[var(--surface-card)] border-[var(--panel-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)]'
                  }`}
                >
                  <QrCode className="w-6 h-6 text-[var(--primary-hover)]" />
                  <span className="text-xs font-bold">QRIS</span>
                </button>

                <button
                  onClick={() => {
                    setPaymentMethod('DEBIT');
                    setCashPaid(order.total || menuCalcTotal);
                  }}
                  className={`p-3.5 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    paymentMethod === 'DEBIT'
                      ? 'bg-[var(--brand-50)] border-[var(--primary)] ring-2 ring-[var(--primary)]/20 text-[var(--primary-text)] font-bold'
                      : 'bg-[var(--surface-card)] border-[var(--panel-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)]'
                  }`}
                >
                  <CreditCard className="w-6 h-6 text-[var(--text-primary)]" />
                  <span className="text-xs font-bold">DEBIT / EDC</span>
                </button>
              </div>

              <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider block mt-3 mb-2">
                ONLINE MERCHANT (SINKRON STOK & JURNAL)
              </label>
              <div className="grid grid-cols-3 gap-3">
                {ONLINE_MERCHANT_CHANNELS.map((ch) => {
                  const meta = ONLINE_MERCHANT_META[ch];
                  const selected = paymentMethod === ch;
                  return (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => {
                        setPaymentMethod(ch);
                        const initialGross = order.merchantGrossTotal || order.total || menuCalcTotal;
                        setMerchantGrossInput(initialGross > 0 ? String(initialGross) : '');
                        setCashPaid(initialGross);
                      }}
                      className={`p-3 rounded-2xl border flex flex-col items-center justify-center gap-1 transition-all cursor-pointer ${
                        selected
                          ? 'ring-2 ring-[var(--primary)]/20 font-extrabold'
                          : 'bg-[var(--surface-card)] border-[var(--panel-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)]'
                      }`}
                      style={
                        selected
                          ? { background: meta.badgeBg, borderColor: meta.activeBorder, color: meta.badgeText }
                          : undefined
                      }
                    >
                      <Bike className="w-5 h-5" style={{ color: selected ? meta.badgeText : 'var(--primary-hover)' }} />
                      <span className="text-xs font-extrabold">{meta.fullLabel}</span>
                    </button>
                  );
                })}
              </div>
              </>}
            </div>

            {canSettle && joinableOrders.length > 0 && (
              <div className="rounded-2xl border border-[var(--panel-border)]">
                <button
                  type="button"
                  aria-expanded={isJoinOpen}
                  onClick={() => setIsJoinOpen(!isJoinOpen)}
                  className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-2 px-4 text-left text-xs font-bold"
                >
                  <span>Gabung tagihan lain</span>
                  <span className="text-[var(--text-secondary)]">
                    {joinedOrders.length ? `${joinedOrders.length} digabung, +Rp ${joinedTotal.toLocaleString('id-ID')}` : isJoinOpen ? 'Tutup' : 'Pilih'}
                  </span>
                </button>
                {isJoinOpen && (
                  <ul className="max-h-56 divide-y divide-[var(--panel-border-light)] overflow-y-auto border-t border-[var(--panel-border)]">
                    {sortedJoinable.map((bill) => (
                      <li key={bill.id}>
                        <label className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2 text-xs hover:bg-[var(--surface-secondary)]">
                          <input type="checkbox" checked={joinedIds.includes(bill.id)} onChange={() => toggleJoined(bill)} className="h-5 w-5 shrink-0 accent-emerald-700" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-bold">{formatOrderLabel(bill)} · {bill.customerName || 'Guest'}</span>
                            <span className="block text-[var(--text-secondary)]">{bill.type === 'TAKE_AWAY' ? 'Take away' : `Meja ${bill.tableNumber || '-'}`}</span>
                          </span>
                          <span className="font-mono font-bold">Rp {bill.total.toLocaleString('id-ID')}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Cash Paid Input & Quick Nominals */}
            {!isSplitPay && paymentMethod === 'CASH' && (
              <div className="space-y-3">
                <div>
                  <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider block mb-1">
                    UANG DITERIMA
                  </label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 font-bold text-lg text-[var(--text-tertiary)]">
                      Rp
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label="Uang diterima"
                      // Sentuhan pertama memilih seluruh angka, jadi kasir langsung mengetik nominal baru.
                      onFocus={(e) => e.currentTarget.select()}
                      onClick={(e) => e.currentTarget.select()}
                      value={cashPaid ? cashPaid.toLocaleString('id-ID') : ''}
                      onChange={(e) => setCashPaid(Number(e.target.value.replace(/\D/g, '').slice(0, 10)) || 0)}
                      className="ui-input w-full !pl-12 !pr-4 py-3 text-2xl font-bold"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-[var(--text-secondary)] uppercase tracking-wider block mb-2">
                    PILIH NOMINAL PAS / CEPAT
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {nominals.map((nom) => (
                      <button
                        key={nom.label}
                        onClick={() => setCashPaid(nom.value)}
                        className={`py-2.5 rounded-full border font-bold text-xs transition-all cursor-pointer ${
                          cashPaid === nom.value
                            ? 'bg-[var(--primary-solid)] text-white border-[var(--primary)] shadow-sm'
                            : 'bg-[var(--surface-secondary)] text-[var(--text-primary)] border-[var(--panel-border)] hover:bg-[var(--panel-border-light)]'
                        }`}
                      >
                        {nom.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Kembalian Box */}
                <div className="bg-[var(--brand-50)] border border-[var(--brand-200)] p-3.5 rounded-2xl flex justify-between items-center">
                  <span className="font-bold text-xs text-[var(--primary-text)]">UANG KEMBALIAN</span>
                  <span className="font-bold text-xl text-[var(--primary-text)] font-mono">
                    Rp {changeAmount.toLocaleString('id-ID')}
                  </span>
                </div>
                {(cashPaid < totalAmount || isCashUnreasonable) && (
                  <p role="alert" className="text-[12px] font-bold text-rose-700">
                    {isCashUnreasonable ? 'Kembaliannya lebih dari Rp 1.000.000. Periksa lagi uang yang diterima.' : `Uang kurang Rp ${(totalAmount - cashPaid).toLocaleString('id-ID')}`}
                  </p>
                )}
              </div>
            )}

            {!isSplitPay && paymentMethod === 'QRIS' && (
              <div className="bg-[var(--surface-secondary)] p-6 rounded-2xl border border-[var(--panel-border)] text-center space-y-2">
                <QrCode className="w-12 h-12 text-[var(--primary-text)] mx-auto" />
                <p className="font-bold text-[13px] text-[var(--text-primary)]">Pelanggan memindai QRIS outlet di meja kasir</p>
                <p className="text-[12px] text-[var(--text-secondary)] font-semibold">Pastikan uang sudah masuk sebelum menekan Bayar. Sistem tidak memeriksanya otomatis.</p>
              </div>
            )}

            {!isSplitPay && paymentMethod === 'DEBIT' && (
              <div className="bg-[var(--surface-secondary)] p-6 rounded-2xl border border-[var(--panel-border)] text-center space-y-2">
                <CreditCard className="w-12 h-12 text-[var(--primary-text)] mx-auto" />
                <p className="font-bold text-xs text-[var(--text-primary)]">Gesek atau Tap Kartu Debit/Kredit pada Mesin EDC</p>
              </div>
            )}

            {activeMerchant && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-700 text-white">
                    <Bike className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-xs font-extrabold text-[var(--text-primary)]">
                      Order Online {ONLINE_MERCHANT_META[activeMerchant].fullLabel}
                    </p>
                    <p className="text-[11px] font-semibold text-[var(--text-secondary)] leading-relaxed">
                      Tidak menambah uang tunai laci kasir. Stok resep &amp; kemasan terpotong otomatis, dan masuk sebagai penghasilan kotor sementara di Rekomendasi Jurnal {ONLINE_MERCHANT_META[activeMerchant].shortLabel}.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <label className="block space-y-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-secondary)]">
                      Kode / PIN Order Merchant (Opsional)
                    </span>
                    <div className="relative">
                      <Hash className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={merchantOrderCode}
                        onChange={(e) => setMerchantOrderCode(e.target.value)}
                        placeholder="Mis. GF-492 / F-108"
                        className="ui-input w-full !pl-9 text-xs font-bold"
                      />
                    </div>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-secondary)]">
                      Penghasilan Kotor Sementara (Rp)
                    </span>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-extrabold text-slate-400">Rp</span>
                      <input
                        type="number"
                        min={0}
                        inputMode="numeric"
                        value={merchantGrossInput}
                        onChange={(e) => setMerchantGrossInput(e.target.value)}
                        placeholder={menuCalcTotal.toLocaleString('id-ID')}
                        className="ui-input w-full !pl-9 font-mono text-xs font-extrabold"
                      />
                    </div>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Live Receipt Preview */}
          <div className="flex flex-col justify-between rounded-2xl border border-[var(--panel-border)] bg-white p-4 font-mono text-[11px] leading-relaxed shadow-sm md:col-span-2">
            <div className="space-y-2">
              <div className="text-center pb-2 border-b border-dashed border-[var(--panel-border-strong)]">
                {profile.logoUrl && <img src={profile.logoUrl} alt="Logo" className="mx-auto mb-1.5 h-10 w-10 object-contain" />}
                <p className="font-bold text-sm text-[var(--text-primary)]">{profile.name}</p>
                <p className="text-[10px] font-bold text-[var(--text-tertiary)]">NOTA {order.orderNumber || ''}</p>
                <p className="text-[10px] text-[var(--text-secondary)] font-sans">{profile.address}</p>
                <p className="text-[11px] text-[var(--text-secondary)] font-sans">{profile.phone}</p>
              </div>

              <div className="py-1 border-b border-dashed border-[var(--panel-border-strong)] space-y-0.5">
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>TGL / JAM</span>
                  <span>{new Date().toLocaleDateString('id-ID')} · {new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>KASIR</span>
                  <span>{order.cashierName || 'SUPER ADMIN'}</span>
                </div>
              </div>

              {/* Items */}
              <div className="py-1 border-b border-dashed border-[var(--panel-border-strong)] space-y-1">
                {order.items?.map((it) => (
                  <div key={it.id}>
                    <p className="font-bold text-[var(--text-primary)]">{it.menuName}</p>
                    <div className="flex justify-between text-[var(--text-secondary)]">
                      <span>{it.quantity} x {it.price.toLocaleString('id-ID')}</span>
                      <span className="font-bold text-[var(--text-primary)]">{(it.quantity * it.price).toLocaleString('id-ID')}</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Totals */}
              <div className="pt-1 space-y-0.5 font-bold">
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>SUBTOTAL</span>
                  <span>{order.subtotal?.toLocaleString('id-ID')}</span>
                </div>
                {joinedOrders.map((bill) => (
                  <div key={bill.id} className="flex justify-between gap-2 text-[var(--text-secondary)]">
                    <span className="truncate">+ {formatOrderLabel(bill)} {bill.customerName || 'Guest'}</span>
                    <span>{bill.total.toLocaleString('id-ID')}</span>
                  </div>
                ))}
                {activeMerchant && (
                  <div className="flex justify-between text-[var(--text-secondary)]">
                    <span>MERCHANT</span>
                    <span>{formatPaymentMethodLabel(paymentMethod, activeMerchant)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[var(--primary-hover)] text-xs font-bold pt-1">
                  <span>{activeMerchant ? 'KOTOR MERCHANT' : 'TOTAL'}</span>
                  <span>{totalAmount.toLocaleString('id-ID')}</span>
                </div>
              </div>
            </div>

            <div className="text-center pt-4 border-t border-dashed border-[var(--panel-border-strong)] text-[11px] text-[var(--text-tertiary)] font-sans font-bold">
              TERIMA KASIH ATAS KUNJUNGAN ANDA
            </div>
          </div>
        </div>

        {/* Modal Actions Footer */}
        <div className="p-4 bg-[var(--surface-secondary)] border-t border-[var(--panel-border)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <button
            onClick={onClose}
            disabled={isSubmitting}
            className="ui-button ui-button-secondary px-5 py-3 text-xs flex items-center gap-1.5"
          >
            <X className="w-4 h-4" /> Tutup
          </button>

          <div className="flex w-full items-center gap-2 sm:w-auto sm:gap-3">
            <button
              onClick={() => void handlePay(false)}
              disabled={!canProcessPayment}
              className="ui-button ui-button-secondary min-w-0 flex-1 px-2 py-3 text-xs flex items-center gap-1.5 sm:flex-none sm:px-5"
            >
              <Check className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" /> {isSubmitting ? 'Memproses...' : 'Bayar Tanpa Cetak'}
            </button>

            <button
              onClick={() => void handlePay(true)}
              disabled={!canProcessPayment}
              className="ui-button ui-button-primary min-w-0 flex-1 px-2 py-3 text-xs flex items-center gap-1.5 sm:flex-none sm:px-6"
            >
              <Printer className="h-4 w-4 shrink-0" /> {isSubmitting ? 'Memproses...' : 'Bayar & Cetak Struk'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
