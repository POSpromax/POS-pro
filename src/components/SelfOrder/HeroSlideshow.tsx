import React, { useEffect, useState } from 'react';
import type { HeroPhoto } from '../../utils/landingCustomization';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { BowlGlyph } from './LandingPromoCarousel';

const SLIDE_MS = 4200;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Foto hero bergilir: crossfade + zoom-out pelan (Ken Burns) tiap 4,2 detik.
 * Hanya slide aktif dan berikutnya yang dimuat lebih dulu; sisanya lazy.
 * Berhenti saat tab tersembunyi atau HP meminta animasi dikurangi.
 */
export const HeroSlideshow: React.FC<{ photos: HeroPhoto[]; className?: string }> = ({ photos, className = '' }) => {
  const [active, setActive] = useState(0);
  const count = photos.length;

  useEffect(() => {
    setActive(0);
  }, [count]);

  useEffect(() => {
    if (count < 2 || prefersReducedMotion()) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setActive((current) => (current + 1) % count);
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [count]);

  if (!count) {
    return (
      <div className={`so5-slides so5-slides-empty ${className}`}>
        <BowlGlyph className="so5-slides-glyph" />
      </div>
    );
  }

  return (
    <div className={`so5-slides ${className}`} aria-roledescription="carousel" aria-label="Foto menu">
      {photos.map((photo, index) => {
        const isActive = index === active;
        const isNext = index === (active + 1) % count;
        return (
          <img
            key={photo.key}
            src={optimizeCloudinaryImage(photo.src, 900)}
            alt={isActive ? photo.alt : ''}
            aria-hidden={!isActive}
            data-active={isActive}
            loading={index === 0 || isNext ? 'eager' : 'lazy'}
            fetchPriority={index === 0 ? 'high' : 'auto'}
            decoding="async"
            className="so5-slide"
          />
        );
      })}
      {count > 1 && (
        <div className="so5-slide-dots" role="tablist" aria-label="Pilih foto">
          {photos.map((photo, index) => (
            <button
              key={photo.key}
              type="button"
              role="tab"
              aria-selected={index === active}
              aria-label={`Foto ${index + 1} dari ${count}`}
              data-active={index === active}
              onClick={() => setActive(index)}
              className="so5-slide-dot"
            />
          ))}
        </div>
      )}
    </div>
  );
};
