import React, { useEffect, useRef, useState } from 'react';
import { BellRing, Check, LoaderCircle } from 'lucide-react';
import { SELF_ORDER_STAGE_LABELS, selfOrderStageIndex, type SelfOrderStage } from '../../utils/selfOrderProgress';

interface Props {
  stage: SelfOrderStage;
  orderNumber?: string;
  tableNumber?: string;
  branchName: string;
  isPaid: boolean;
  headerAction?: React.ReactNode;
  /** Panggil kasir; hanya ditawarkan bila pesanan lama belum diterima. */
  onCallCashier?: () => void;
  isCalling?: boolean;
  callCooldown?: boolean;
}

const LONG_WAIT_SECONDS = 120;
const TIP_MS = 7_000;

const TIPS: Record<SelfOrderStage, string[]> = {
  WAITING: [
    'Pesanan sudah tersimpan. Halaman ini berubah sendiri begitu diterima.',
    'Tidak perlu mengirim ulang, satu kali saja sudah cukup.',
    'Pembayaran dilakukan langsung di kasir.',
  ],
  ACCEPTED: [
    'Ketuk panci sambil menunggu, baksonya bisa melompat.',
    'Mau tambah minum? Tambahan masuk ke tagihan yang sama.',
    'Suka pedas? Cicipi kuahnya dulu, baru tambah sambal.',
  ],
  COOKING: [
    'Ketuk panci sambil menunggu, baksonya bisa melompat.',
    'Kuah paling nikmat selagi hangat.',
    'Suka pedas? Cicipi kuahnya dulu, baru tambah sambal.',
  ],
  READY: ['Selamat menikmati! Pembayaran dilakukan langsung di kasir.'],
  CANCELLED: [],
};

const formatWait = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const Steam = ({ x, y }: { x: number; y: number }) => (
  <g className="so6-steam" transform={`translate(${x} ${y})`}>
    <path d="M-26 0c-7-9 7-15 0-25" /><path d="M0-4c-7-9 7-15 0-25" /><path d="M26 0c-7-9 7-15 0-25" />
  </g>
);

/** HP pelanggan → tiket → meja kasir. */
const SendingScene = () => (
  <>
    <path className="so6-route" d="M86 92C120 42 200 42 236 88" />
    <g transform="translate(40 70)">
      <rect width="46" height="82" rx="10" className="so6-ink" /><rect x="5" y="9" width="36" height="60" rx="4" className="so6-paper" />
      <circle cx="23" cy="28" r="8" className="so6-brand" /><path d="M12 46h22M12 54h15" className="so6-line" />
    </g>
    <g transform="translate(212 84)">
      <rect y="34" width="76" height="36" rx="8" className="so6-brand" /><rect x="-6" y="28" width="88" height="11" rx="5.5" className="so6-brand-deep" />
      <g className="so6-bell"><path d="M22 26a16 16 0 0 1 32 0Z" className="so6-gold" /><rect x="17" y="25" width="42" height="5" rx="2.5" className="so6-ink" /><circle cx="38" cy="8" r="3.5" className="so6-ink" /></g>
    </g>
    <g className="so6-ticket-x"><g className="so6-ticket-y">
      <path d="M-14-18h28v34l-4.7-4-4.6 4-4.7-4-4.7 4-4.6-4-4.7 4Z" className="so6-paper so6-paper-edge" />
      <path d="M-8-9H8M-8-2H8M-8 5h9" className="so6-line" />
    </g></g>
  </>
);

const POT_BALLS = [{ x: 112, r: 13 }, { x: 137, r: 15 }, { x: 163, r: 14 }, { x: 188, r: 15 }, { x: 211, r: 12 }];

const PotScene = ({ cooking, jump }: { cooking: boolean; jump: { index: number; count: number } }) => (
  <>
    <Steam x={160} y={62} />
    <ellipse cx="160" cy="92" rx="70" ry="13" className="so6-broth" />
    {POT_BALLS.map((ball, index) => (
      <g key={index} className="so6-bob" style={{ ['--i' as string]: index }}>
        <g key={jump.index === index ? jump.count : 0} className={jump.count && jump.index === index ? 'so6-jump' : undefined}>
          <circle cx={ball.x} cy="88" r={ball.r} className="so6-ball" /><circle cx={ball.x - 4} cy="83" r="3" className="so6-ball-shine" />
        </g>
      </g>
    ))}
    <path d="M88 94c18 9 126 9 144 0l-6 50a14 14 0 0 1-14 12H108a14 14 0 0 1-14-12Z" className="so6-brand" />
    <path d="M88 94c18 9 126 9 144 0l-1 9c-20 9-122 9-142 0Z" className="so6-brand-deep" />
    <path d="M88 106H74a7 7 0 0 0 0 14h15M232 106h14a7 7 0 0 1 0 14h-15" className="so6-handle" />
    {cooking && [124, 160, 196].map((x, index) => (
      <path key={x} style={{ ['--i' as string]: index }} className="so6-flame" d={`M${x} 160c9 9 11 14 8 20a9 9 0 0 1-16 0c-3-6 2-9 8-20Z`} />
    ))}
  </>
);

const BowlScene = () => (
  <>
    <Steam x={160} y={58} />
    <ellipse cx="160" cy="96" rx="76" ry="16" className="so6-broth" />
    <path d="M100 98c10-10 18 8 28-2s18 8 28-2 18 8 28-2 18 8 30-1" className="so6-noodle" />
    {[{ x: 132, y: 86, r: 17 }, { x: 166, y: 81, r: 19 }, { x: 198, y: 88, r: 15 }].map((ball) => (
      <g key={ball.x}><circle cx={ball.x} cy={ball.y} r={ball.r} className="so6-ball" /><circle cx={ball.x - 5} cy={ball.y - 6} r="3.5" className="so6-ball-shine" /></g>
    ))}
    <path d="M110 92c4-7 11-8 17-5-4 6-10 8-17 5ZM205 98c5-6 12-6 17-2-5 5-11 6-17 2Z" className="so6-leaf" />
    <path d="M80 98c22 13 138 13 160 0-2 36-26 62-54 62h-52c-28 0-52-26-54-62Z" className="so6-brand" />
    <path d="M80 98c22 13 138 13 160 0l-1 10c-26 11-132 11-158 0Z" className="so6-brand-deep" />
    {[[70, 56], [252, 62], [232, 34]].map(([x, y], index) => (
      <path key={x} style={{ ['--i' as string]: index }} className="so6-spark" d={`M${x} ${y - 8}l2.4 5.6 5.6 2.4-5.6 2.4-2.4 5.6-2.4-5.6-5.6-2.4 5.6-2.4Z`} />
    ))}
  </>
);

const stageCopy = (stage: SelfOrderStage, branchName: string, table: string): { title: string; body: string } => ({
  WAITING: { title: 'Menunggu kasir menerima', body: `Pesanan sudah sampai di ${branchName}. Kasir sedang mengeceknya.` },
  ACCEPTED: { title: 'Pesanan diterima kasir', body: `Dapur segera menyiapkannya. Silakan tetap di ${table}.` },
  COOKING: { title: 'Sedang disiapkan dapur', body: `Sebentar lagi matang. Silakan tetap di ${table}.` },
  READY: { title: 'Pesanan siap!', body: `Siap disajikan ke ${table}.` },
  CANCELLED: { title: 'Pesanan dibatalkan', body: 'Pesanan ini tidak diproses. Silakan tanyakan ke kasir.' },
})[stage];

/** Kartu utama setelah pesanan dikirim: ilustrasi per tahap, status, dan bantuan bila lama. */
export const OrderProgressCard: React.FC<Props> = ({
  stage, orderNumber, tableNumber, branchName, isPaid, headerAction, onCallCashier, isCalling = false, callCooldown = false,
}) => {
  const [waited, setWaited] = useState(0);
  const [tipIndex, setTipIndex] = useState(0);
  const [jump, setJump] = useState({ index: 0, count: 0 });
  const previousStage = useRef(stage);
  const [justAccepted, setJustAccepted] = useState(false);

  useEffect(() => {
    const before = previousStage.current;
    previousStage.current = stage;
    setTipIndex(0);
    if (selfOrderStageIndex(stage) > selfOrderStageIndex(before)) {
      setJustAccepted(before === 'WAITING');
      // Getar singkat supaya tamu tahu walau tidak sedang menatap layar.
      try { navigator.vibrate?.(stage === 'READY' ? [90, 60, 90] : 70); } catch { /* tidak didukung */ }
    }
    if (stage !== 'WAITING') return undefined;
    // Dihitung dari jam, bukan jumlah detak: HP menghentikan timer saat layar terkunci.
    const startedAt = Date.now();
    setWaited(0);
    const timer = window.setInterval(() => setWaited(Math.floor((Date.now() - startedAt) / 1000)), 1_000);
    return () => window.clearInterval(timer);
  }, [stage]);

  const tips = TIPS[stage];
  useEffect(() => {
    if (tips.length < 2) return undefined;
    const timer = window.setInterval(() => setTipIndex((index) => (index + 1) % tips.length), TIP_MS);
    return () => window.clearInterval(timer);
  }, [tips]);

  const current = selfOrderStageIndex(stage);
  const table = tableNumber && tableNumber !== '-' ? `meja ${tableNumber}` : 'meja Anda';
  const copy = stageCopy(stage, branchName, table);
  const hasPot = stage === 'ACCEPTED' || stage === 'COOKING';
  const longWait = stage === 'WAITING' && waited >= LONG_WAIT_SECONDS;
  const scene = (
    <svg viewBox="0 0 320 194" aria-hidden="true" className="so6-svg">
      <ellipse cx="160" cy={stage === 'COOKING' ? 184 : 164} rx="112" ry="9" className="so6-floor" />
      {stage === 'WAITING' ? <SendingScene /> : hasPot ? <PotScene cooking={stage === 'COOKING'} jump={jump} /> : <BowlScene />}
    </svg>
  );

  return (
    <section className="so-card so5-card-rise so6-card" data-stage={stage}>
      <div className="flex items-center justify-between gap-3 p-4 pb-0">
        <p className="min-w-0 truncate text-[12px] font-bold text-[var(--so-text-muted)]">{orderNumber}{tableNumber ? ` · Meja ${tableNumber}` : ''}</p>
        {headerAction}
      </div>

      {stage !== 'CANCELLED' && (
        <div className="so6-stage" key={hasPot ? 'POT' : stage}>
          {hasPot ? (
            <button type="button" className="so6-tap" aria-label="Ketuk panci, bakso melompat"
              onClick={() => setJump(({ count }) => ({ index: (count * 2 + 1) % POT_BALLS.length, count: count + 1 }))}>
              {scene}
            </button>
          ) : scene}
          {justAccepted && stage !== 'WAITING' && (
            <span className="so6-stamp" aria-hidden="true"><Check className="h-6 w-6 stroke-[3.5]" /></span>
          )}
          {hasPot && jump.count > 0 && <span className="so6-count" aria-hidden="true">{jump.count}× melompat</span>}
        </div>
      )}

      <div className="px-5 pb-5 pt-3 text-center">
        <div aria-live="polite" aria-atomic="true">
          <h2 className="text-[24px] font-extrabold leading-tight tracking-[-.02em] text-[var(--so-text)]">{copy.title}</h2>
          <p className="mx-auto mt-1.5 max-w-[30ch] text-[14px] font-medium leading-relaxed text-[var(--so-text-soft)]">{copy.body}</p>
        </div>

        {stage !== 'CANCELLED' && (
          <ol className="so6-steps" aria-label="Tahap pesanan">
            {SELF_ORDER_STAGE_LABELS.map((label, index) => (
              <li key={label} data-state={index < current || stage === 'READY' ? 'done' : index === current ? 'now' : 'next'} aria-current={index === current ? 'step' : undefined}>
                <span className="so6-dot">{(index < current || stage === 'READY') && <Check className="h-3.5 w-3.5 stroke-[3.5]" />}</span>
                {label}
              </li>
            ))}
          </ol>
        )}

        {longWait && onCallCashier ? (
          <div className="mt-4 rounded-2xl bg-[var(--so-brand-soft)] p-3.5">
            <p className="text-[13px] font-semibold leading-relaxed text-[var(--so-text)]">Sudah {formatWait(waited)} belum diterima. Pesanan tetap tersimpan, kasir mungkin sedang ramai.</p>
            <button type="button" onClick={onCallCashier} disabled={isCalling || callCooldown}
              className="so-primary-button mt-3 disabled:opacity-60">
              {isCalling ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />} {callCooldown ? 'Kasir sudah dipanggil' : 'Panggil kasir'}
            </button>
          </div>
        ) : tips.length > 0 && !(stage === 'READY' && isPaid) ? (
          <p key={`${stage}-${tipIndex}`} className="so6-tip">{tips[tipIndex % tips.length]}</p>
        ) : null}
        {stage === 'WAITING' && !longWait && <p className="mt-1 text-[12px] font-semibold tabular-nums text-[var(--so-text-muted)]">Menunggu {formatWait(waited)}</p>}
      </div>
    </section>
  );
};
