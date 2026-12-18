import React, { useEffect, useRef, useState } from 'react';
import type { HeroPhoto } from '../../utils/landingCustomization';
import { optimizeLandingBackgroundImage } from '../../utils/imageUrl';
import { BowlGlyph } from './LandingPromoCarousel';
import { reducedMotion } from './selfOrderMotion';

const SLIDE_MS = 4600;

/**
 * Hero foto bergilir:
 * - foto baru terbuka melingkar dari bawah (circle reveal) sambil zoom pelan,
 * - foto lama mundur sedikit di belakangnya,
 * - bilah progres ala Stories di atas; ketuk untuk lompat, tahan untuk jeda.
 * Hanya clip-path/transform/opacity; berhenti saat tab tersembunyi atau reduced-motion.
 */
export const HeroSlideshow: React.FC<{ photos: HeroPhoto[]; className?: string }> = ({ photos, className = '' }) => {
  const [active, setActive] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [cycle, setCycle] = useState(0);
  const [firstLoaded, setFirstLoaded] = useState(false);
  const [warmSlides, setWarmSlides] = useState<Record<number, true>>({ 0: true });
  const count = photos.length;
  const activeRef = useRef(0);
  activeRef.current = active;

  const goTo = (index: number) => {
    if (index === activeRef.current) return;
    setPrev(activeRef.current);
    setActive(index);
    setCycle((value) => value + 1);
  };

  useEffect(() => {
    setActive(0);
    setPrev(null);
    setFirstLoaded(false);
    setWarmSlides({ 0: true });
  }, [count]);

  // Preload bertahap: saat awal buka landing page hanya unduh slide ke-1 agar hemat kuota,
  // slide berikutnya baru dihangatkan satu per satu setelah slide pertama tampil.
  useEffect(() => {
    if (!count) return;
    setWarmSlides((current) => {
      const nextIndex = (active + 1) % count;
      const needActive = !current[active];
      const needNext = firstLoaded && count > 1 && !current[nextIndex];
      if (!needActive && !needNext) return current;
      const updated: Record<number, true> = { ...current, [active]: true };
      if (firstLoaded && count > 1) updated[nextIndex] = true;
      return updated;
    });
  }, [active, count, firstLoaded]);

  useEffect(() => {
    if (count < 2 || paused || reducedMotion()) return undefined;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') { setCycle((value) => value + 1); return; }
      goTo((activeRef.current + 1) % count);
    }, SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [count, paused, cycle]);

  if (!count) {
    return (
      <div className={`so5-slides so5-slides-empty ${className}`}>
        <BowlGlyph className="so5-slides-glyph" />
      </div>
    );
  }

  return (
    <div
      className={`so5-slides ${className}`}
      aria-roledescription="carousel"
      aria-label="Foto menu"
      onPointerDown={() => setPaused(true)}
      onPointerUp={() => setPaused(false)}
      onPointerCancel={() => setPaused(false)}
      onPointerLeave={() => setPaused(false)}
    >
      {photos.map((photo, index) => {
        const state = index === active ? 'active' : index === prev ? 'prev' : 'idle';
        const shouldMount = index === 0 || index === active || index === prev || Boolean(warmSlides[index]);
        if (!shouldMount) return null;
        return (
          <img
            key={photo.key}
            src={optimizeLandingBackgroundImage(photo.src, 560)}
            alt={state === 'active' ? photo.alt : ''}
            aria-hidden={state !== 'active'}
            data-state={state}
            data-first={cycle === 0 && index === 0 ? 'true' : undefined}
            loading={index === 0 ? 'eager' : 'lazy'}
            fetchPriority={index === 0 ? 'high' : 'low'}
            decoding="async"
            onLoad={index === 0 ? () => setFirstLoaded(true) : undefined}
            onError={index === 0 ? () => setFirstLoaded(true) : undefined}
            className="so5-slide"
          />
        );
      })}
      {count > 1 && (
        <div className="so5-stories" role="tablist" aria-label="Pilih foto">
          {photos.map((photo, index) => (
            <button
              key={photo.key}
              type="button"
              role="tab"
              aria-selected={index === active}
              aria-label={`Foto ${index + 1} dari ${count}`}
              data-state={index < active ? 'done' : index === active ? 'active' : 'todo'}
              data-paused={paused || undefined}
              onClick={(event) => { event.stopPropagation(); goTo(index); }}
              className="so5-story"
            >
              <span key={index === active ? `a${cycle}` : 'x'} className="so5-story-fill" style={{ ['--so5-slide-ms' as string]: `${SLIDE_MS}ms` }} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
