/**
 * Motion self-order: kecil, tanpa pustaka, hanya transform/opacity.
 * Semua efek mati otomatis bila HP meminta animasi dikurangi.
 */
import { flushSync } from 'react-dom';

export const reducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

type ViewTransitionDocument = Document & { startViewTransition?: (cb: () => void) => unknown };

export const supportsViewTransition = () =>
  typeof document !== 'undefined' && typeof (document as ViewTransitionDocument).startViewTransition === 'function';

/**
 * Pindah layar dengan View Transitions (dorong ala iOS: layar baru masuk dari kanan,
 * layar lama mundur sedikit). Browser tanpa dukungan memakai animasi CSS biasa.
 */
export function runStepTransition(direction: 'forward' | 'backward', update: () => void) {
  const doc = document as ViewTransitionDocument;
  if (!supportsViewTransition() || reducedMotion()) {
    update();
    return;
  }
  document.documentElement.dataset.soDir = direction;
  doc.startViewTransition!(() => flushSync(update));
}

/**
 * "Terbang ke keranjang": salinan kecil foto menu melengkung dari kartu ke bilah
 * keranjang. Satu elemen sementara, dihapus begitu animasi selesai.
 */
export function flyToCart(from: DOMRect | null, imageSrc?: string) {
  if (!from || reducedMotion() || typeof document === 'undefined') return;
  const target = document.querySelector('.so-floating-island')?.getBoundingClientRect();
  const endX = target ? target.left + 34 : window.innerWidth / 2;
  const endY = target ? target.top + target.height / 2 : window.innerHeight - 48;
  const size = Math.min(84, from.width * 0.55);
  const startX = from.left + from.width / 2;
  const startY = from.top + from.height * 0.38;

  const ghost = document.createElement('div');
  ghost.className = 'so5-fly';
  ghost.style.width = `${size}px`;
  ghost.style.height = `${size}px`;
  ghost.style.left = `${startX - size / 2}px`;
  ghost.style.top = `${startY - size / 2}px`;
  if (imageSrc) ghost.style.backgroundImage = `url("${imageSrc.replace(/"/g, '%22')}")`;
  document.body.appendChild(ghost);

  const dx = endX - startX;
  const dy = endY - startY;
  const animation = ghost.animate([
    { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 },
    { transform: `translate3d(${dx * 0.45}px, ${Math.min(dy * 0.2, -60)}px, 0) scale(.82) rotate(-12deg)`, opacity: 1, offset: 0.45 },
    { transform: `translate3d(${dx}px, ${dy}px, 0) scale(.18) rotate(-24deg)`, opacity: 0.4 },
  ], { duration: 640, easing: 'cubic-bezier(.45,0,.2,1)' });
  animation.onfinish = () => {
    ghost.remove();
    document.querySelector('.so-floating-island')?.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.045)' }, { transform: 'scale(1)' }],
      { duration: 360, easing: 'cubic-bezier(.34,1.56,.64,1)' },
    );
  };
  animation.oncancel = () => ghost.remove();
}

/**
 * Umpan balik di kartu menu saat ditambah: kartu memantul, tombol + berputar,
 * dan label "+1" naik lalu hilang. Satu elemen sementara, dihapus otomatis.
 */
export function bumpCard(stage: HTMLElement | null) {
  if (!stage || reducedMotion()) return;
  const card = stage.closest('.so-product-card') as HTMLElement | null;
  card?.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(.95)' }, { transform: 'scale(1.03)' }, { transform: 'scale(1)' }],
    { duration: 460, easing: 'cubic-bezier(.34,1.56,.64,1)' },
  );
  stage.querySelector('.so-add-fab')?.animate(
    [{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(180deg) scale(1.25)' }, { transform: 'rotate(360deg) scale(1)' }],
    { duration: 520, easing: 'cubic-bezier(.34,1.56,.64,1)' },
  );
  const plus = document.createElement('span');
  plus.className = 'so5-plus-one';
  plus.textContent = '+1';
  stage.appendChild(plus);
  const animation = plus.animate(
    [
      { transform: 'translate3d(-50%, 0, 0) scale(.6)', opacity: 0 },
      { transform: 'translate3d(-50%, -26px, 0) scale(1.1)', opacity: 1, offset: 0.35 },
      { transform: 'translate3d(-50%, -54px, 0) scale(1)', opacity: 0 },
    ],
    { duration: 820, easing: 'cubic-bezier(.2,.7,.3,1)' },
  );
  animation.onfinish = () => plus.remove();
  animation.oncancel = () => plus.remove();
}
