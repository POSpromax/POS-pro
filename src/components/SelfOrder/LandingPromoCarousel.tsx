import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { LandingPromo } from '../../types/pos';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { safeExternalUrl } from '../../utils/landingCustomization';

const AUTOPLAY_MS = 5500;

/** Mangkuk bakso merek: dipakai sebagai seni banner saat promo tanpa gambar. */
export const BowlGlyph: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 512 512" aria-hidden="true" className={className}>
    <g fill="currentColor">
      <circle className="so-ball so-ball-1" cx="256" cy="122" r="44" />
      <circle className="so-ball so-ball-2" cx="211" cy="188" r="44" />
      <circle className="so-ball so-ball-3" cx="301" cy="188" r="44" />
      <circle className="so-ball so-ball-4" cx="166" cy="254" r="44" />
      <circle className="so-ball so-ball-5" cx="256" cy="254" r="44" />
      <circle className="so-ball so-ball-6" cx="346" cy="254" r="44" />
      <path d="M86 286h340a14 14 0 0 1 14 14v6a14 14 0 0 1-14 14h-6c-10 62-74 106-164 106s-154-44-164-106h-6a14 14 0 0 1-14-14v-6a14 14 0 0 1 14-14Z" />
      <rect x="206" y="420" width="100" height="22" rx="11" />
    </g>
  </svg>
);

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Banner promo bergaya iOS: geser (snap) + berganti otomatis tiap 5,5 detik,
 * berhenti saat disentuh/di-hover, tab tersembunyi, atau reduced-motion.
 * Tanpa pustaka: scroll-snap bawaan browser + satu IntersectionObserver.
 */
export const LandingPromoCarousel: React.FC<{ promos: LandingPromo[]; title: string }> = ({ promos, title }) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(0);
  const pausedRef = useRef(false);
  const multiple = promos.length > 1;

  useEffect(() => {
    const row = rowRef.current;
    if (!row || !multiple || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) setActive(Number((entry.target as HTMLElement).dataset.index || 0));
      });
    }, { root: row, threshold: [0.6] });
    Array.from(row.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [multiple, promos.length]);

  const goTo = useCallback((index: number) => {
    const row = rowRef.current;
    const target = row?.children[index] as HTMLElement | undefined;
    if (!row || !target) return;
    row.scrollTo({ left: target.offsetLeft - row.offsetLeft - parseFloat(getComputedStyle(row).paddingLeft || '0'), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, []);

  useEffect(() => {
    if (!multiple || prefersReducedMotion()) return undefined;
    const timer = window.setInterval(() => {
      if (pausedRef.current || document.visibilityState !== 'visible') return;
      goTo((active + 1) % promos.length);
    }, AUTOPLAY_MS);
    return () => window.clearInterval(timer);
  }, [active, goTo, multiple, promos.length]);

  const pause = () => { pausedRef.current = true; };
  const resume = () => { pausedRef.current = false; };

  return (
    <div className="so-promo-block so-inview">
      <div className="mb-2 flex items-center justify-between px-1">
        <p className="so-section-title">{title}</p>
        {multiple && <p className="text-[12px] font-bold tabular-nums text-[var(--so-text-faint)]">{active + 1}/{promos.length}</p>}
      </div>
      <div
        ref={rowRef}
        className="so-snap-row so-promo-row -mx-[18px] flex gap-3 overflow-x-auto px-[18px] pb-1 sm:-mx-5 sm:px-5"
        onPointerDown={pause}
        onPointerUp={resume}
        onPointerCancel={resume}
        onMouseEnter={pause}
        onMouseLeave={resume}
        aria-roledescription="carousel"
        aria-label={title}
      >
        {promos.map((promo, i) => {
          const href = safeExternalUrl(promo.linkUrl);
          const body = (
            <>
              {promo.imageUrl
                ? <img src={optimizeCloudinaryImage(promo.imageUrl, 720)} alt="" loading={i === 0 ? 'eager' : 'lazy'} decoding="async" className="so-promo-photo absolute inset-0 h-full w-full object-cover" />
                : (
                  <span aria-hidden="true" className="so-promo-art absolute inset-0">
                    <span className="so-promo-orb so-promo-orb-a" />
                    <span className="so-promo-orb so-promo-orb-b" />
                    <BowlGlyph className="so-promo-bowl" />
                  </span>
                )}
              <span className={`absolute inset-0 ${promo.imageUrl ? 'bg-[linear-gradient(180deg,rgba(0,0,0,0)_30%,rgba(0,0,0,.72)_100%)]' : 'bg-[linear-gradient(90deg,rgba(90,25,0,.38)_0%,rgba(90,25,0,0)_70%)]'}`} />
              <span className={`relative mt-auto block p-4 text-left text-white ${promo.imageUrl ? 'max-w-[82%]' : 'max-w-[64%]'}`}>
                {promo.badge && <span className="so-promo-badge">{promo.badge}</span>}
                <span className="block text-[17px] font-extrabold leading-tight tracking-[-.01em]">{promo.title}</span>
                {promo.description && <span className="mt-1 block text-[12.5px] font-semibold leading-snug text-white/85 line-clamp-2">{promo.description}</span>}
              </span>
            </>
          );
          const cls = `so-promo-card relative flex h-[176px] shrink-0 snap-center flex-col overflow-hidden rounded-[1.6rem] ${multiple ? 'w-[86%] max-w-[360px]' : 'w-full'}`;
          return href
            ? <a key={promo.id} data-index={i} href={href} target="_blank" rel="noreferrer noopener" className={cls} aria-label={`${i + 1} dari ${promos.length}: ${promo.title}`}>{body}</a>
            : <div key={promo.id} data-index={i} className={cls} aria-label={`${i + 1} dari ${promos.length}: ${promo.title}`}>{body}</div>;
        })}
      </div>
      {multiple && (
        <div className="mt-2.5 flex justify-center gap-1.5">
          {promos.map((promo, i) => (
            <button key={promo.id} type="button" onClick={() => goTo(i)} aria-label={`Promo ${i + 1}`} aria-current={i === active}
              className="so-promo-dot" data-active={i === active} />
          ))}
        </div>
      )}
    </div>
  );
};
