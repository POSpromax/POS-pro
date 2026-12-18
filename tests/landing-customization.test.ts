import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeLandingPromos, landingLinks, landingThemeVars, resolveFeaturedMenus, resolveLandingCopy, safeExternalUrl } from '../src/utils/landingCustomization';
import { optimizeCloudinaryImage, optimizeLandingBackgroundImage } from '../src/utils/imageUrl';

test('safeExternalUrl menolak skema berbahaya dan melengkapi https', () => {
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('data:text/html,x'), null);
  assert.equal(safeExternalUrl('gofood.co.id/x'), 'https://gofood.co.id/x');
  assert.equal(safeExternalUrl(''), null);
});

test('promo lama tetap tampil bila belum ada promo bergambar; promo nonaktif disembunyikan', () => {
  const base: any = { name: 'X', promoBannerTitle: 'Lama' };
  assert.equal(activeLandingPromos(base)[0].title, 'Lama');
  const next: any = { ...base, landingPromos: [{ id: 'a', title: 'Baru' }, { id: 'b', title: 'Off', active: false }] };
  assert.deepEqual(activeLandingPromos(next).map((p) => p.title), ['Baru']);
});

test('tautan brand: instagram profil ikut, url tidak aman dibuang', () => {
  const links = landingLinks({ instagram: '@ujo', tiktok: '', landingLinks: [{ id: '1', type: 'GOFOOD', url: 'javascript:x' }, { id: '2', type: 'MAPS', url: 'maps.app.goo.gl/abc' }] } as any);
  assert.deepEqual(links.map((l) => l.type), ['INSTAGRAM', 'MAPS']);
});

test('warna aksen tidak valid diabaikan', () => {
  assert.deepEqual(landingThemeVars({ landingAccentColor: 'red;}' }, false), {});
  assert.equal(landingThemeVars({ landingAccentColor: '#16a34a' }, false)['--so-brand'], '#16a34a');
});

test('teks landing memakai isian custom, sisanya kembali ke bawaan', () => {
  const night = new Date('2026-12-12T20:00:00');
  const custom = resolveLandingCopy({
    landingGreeting: '  Halo, selamat datang  ',
    landingCtaLabel: 'Pesan Sekarang',
    landingPromoTitle: 'Promo hari ini',
    landingFeaturedTitle: 'Favorit pelanggan',
    landingReviewTitle: 'Ulas kami',
    googleReviewText: 'Ceritakan pengalamanmu',
    landingFooterNote: 'Hanya untuk makan di tempat.',
  }, night);
  assert.deepEqual(custom, {
    greeting: 'Halo, selamat datang',
    ctaLabel: 'Pesan Sekarang',
    promoTitle: 'Promo hari ini',
    featuredTitle: 'Favorit pelanggan',
    reviewTitle: 'Ulas kami',
    reviewNote: 'Ceritakan pengalamanmu',
    footerNote: 'Hanya untuk makan di tempat.',
  });

  const fallback = resolveLandingCopy({}, night);
  assert.equal(fallback.greeting, 'Selamat malam');
  assert.equal(fallback.ctaLabel, 'Mulai Pesan');
  assert.equal(fallback.promoTitle, 'Promo & info');
  assert.equal(fallback.featuredTitle, 'Menu andalan');
  assert.equal(fallback.reviewTitle, 'Beri ulasan di Google');
  assert.equal(fallback.reviewNote, 'Bagikan pengalaman makanmu.');
  assert.equal(fallback.footerNote, null);
});

test('menu andalan mengikuti pilihan & urutan, menyaring menu habis, lalu otomatis', () => {
  const items: any[] = [
    { id: 'a', name: 'A', price: 1000, image: 'https://img/a.jpg', isAvailable: true },
    { id: 'b', name: 'B', price: 2000, isAvailable: true },
    { id: 'c', name: 'C', price: 3000, image: 'https://img/c.jpg' },
    { id: 'd', name: 'D', price: 4000, image: 'https://img/d.jpg', isAvailable: false },
  ];
  assert.deepEqual(resolveFeaturedMenus(items, ['b', 'a']).map((item) => item.id), ['b', 'a']);
  assert.deepEqual(resolveFeaturedMenus(items, ['b', 'tidak-ada']).map((item) => item.id), ['b']);
  assert.deepEqual(resolveFeaturedMenus(items, ['c', 'b'], 1).map((item) => item.id), ['c']);
  assert.deepEqual(resolveFeaturedMenus(items, ['d', 'a']).map((item) => item.id), ['a']);
  // Tanpa pilihan: hanya menu tersedia yang punya foto, sesuai perilaku lama.
  assert.deepEqual(resolveFeaturedMenus(items, []).map((item) => item.id), ['a', 'c']);
  assert.deepEqual(resolveFeaturedMenus(items, undefined, 8).map((item) => item.id), ['a', 'c']);
});

test('optimizeLandingBackgroundImage mengompres hero Cloudinary (q_auto:low, dpr_1.0) dan Unsplash', () => {
  const cloudinaryRaw = 'https://res.cloudinary.com/demo/image/upload/v1700000000/omnipos/hero.jpg';
  const compressed = optimizeLandingBackgroundImage(cloudinaryRaw, 560);
  assert.equal(
    compressed,
    'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:low,c_limit,w_560,dpr_1.0/v1700000000/omnipos/hero.jpg',
  );
  // Idempotent bila URL sudah pernah dioptimasi oleh optimizeCloudinaryImage
  const fromEco = optimizeCloudinaryImage(cloudinaryRaw, 900);
  assert.equal(
    optimizeLandingBackgroundImage(fromEco, 500),
    'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:low,c_limit,w_500,dpr_1.0/v1700000000/omnipos/hero.jpg',
  );

  // Unsplash juga dikecilkan resolusi & kualitasnya
  const unsplash = optimizeLandingBackgroundImage('https://images.unsplash.com/photo-1555396273-367ea4eb4db5?w=1600&auto=format', 560);
  assert.match(unsplash, /w=560/);
  assert.match(unsplash, /q=55/);
});
