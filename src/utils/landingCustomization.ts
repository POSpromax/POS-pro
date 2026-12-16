import type { LandingLink, LandingLinkType, LandingPromo, MenuItem, RestaurantProfile } from '../types/pos';

export const LANDING_LINK_META: Record<LandingLinkType, { label: string; color: string }> = {
  INSTAGRAM: { label: 'Instagram', color: '#e1306c' },
  TIKTOK: { label: 'TikTok', color: '#111111' },
  WHATSAPP: { label: 'WhatsApp', color: '#25d366' },
  MAPS: { label: 'Lokasi', color: '#4285f4' },
  WEBSITE: { label: 'Website', color: '#0f766e' },
  GOFOOD: { label: 'GoFood', color: '#ee2737' },
  GRABFOOD: { label: 'GrabFood', color: '#00b14f' },
  SHOPEEFOOD: { label: 'ShopeeFood', color: '#ee4d2d' },
  OTHER: { label: 'Tautan', color: '#475569' },
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Hanya http(s)/wa.me yang diizinkan: cegah javascript: dan skema berbahaya lain. */
export function safeExternalUrl(raw?: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function expandHex(hex: string) {
  const h = hex.replace('#', '');
  return h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
}

function mix(hex: string, target: number, amount: number) {
  const h = expandHex(hex);
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `#${ch.map((c) => Math.round(c + (target - c) * amount).toString(16).padStart(2, '0')).join('')}`;
}

/** Variabel CSS tema dari warna aksen brand (tetap kontras di mode terang/gelap). */
export function landingThemeVars(profile: Pick<RestaurantProfile, 'landingAccentColor'>, dark: boolean): Record<string, string> {
  const accent = HEX.test(String(profile.landingAccentColor || '')) ? String(profile.landingAccentColor) : '';
  const vars: Record<string, string> = {};
  if (accent) {
    vars['--so-brand'] = accent;
    vars['--so-brand-strong'] = mix(accent, 0, 0.14);
    vars['--so-brand-gradient'] = `linear-gradient(135deg, ${mix(accent, 255, 0.12)} 0%, ${mix(accent, 0, 0.1)} 100%)`;
    vars['--so-brand-soft'] = dark ? mix(accent, 20, 0.78) : mix(accent, 255, 0.9);
    vars['--so-brand-weak'] = mix(accent, 255, 0.45);
  }
  return vars;
}

export function activeLandingPromos(profile: RestaurantProfile): LandingPromo[] {
  const promos = (profile.landingPromos || []).filter((p) => p && p.active !== false && (p.title || p.imageUrl));
  if (promos.length) return promos.slice(0, 8);
  // Kompatibel dengan banner promo lama (satu judul + deskripsi).
  if (profile.promoBannerTitle || profile.promoBannerDescription) {
    return [{ id: 'legacy', title: profile.promoBannerTitle || 'Promo spesial', description: profile.promoBannerDescription, badge: 'Promo' }];
  }
  return [];
}

export function landingLinks(profile: RestaurantProfile): Array<LandingLink & { href: string }> {
  const list: LandingLink[] = [...(profile.landingLinks || [])];
  const has = (t: LandingLinkType) => list.some((l) => l.type === t);
  if (profile.instagram && !has('INSTAGRAM')) list.unshift({ id: 'ig', type: 'INSTAGRAM', url: `https://instagram.com/${profile.instagram.replace('@', '')}` });
  if (profile.tiktok && !has('TIKTOK')) list.push({ id: 'tt', type: 'TIKTOK', url: `https://www.tiktok.com/@${profile.tiktok.replace('@', '')}` });
  return list
    .map((l) => ({ ...l, href: safeExternalUrl(l.url) || '' }))
    .filter((l) => l.href)
    .slice(0, 10);
}

export function timeGreeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 11) return 'Selamat pagi';
  if (h < 15) return 'Selamat siang';
  if (h < 18) return 'Selamat sore';
  return 'Selamat malam';
}

export interface LandingCopy {
  greeting: string;
  ctaLabel: string;
  promoTitle: string;
  featuredTitle: string;
  reviewTitle: string;
  reviewNote: string;
  footerNote: string | null;
}

/**
 * Satu sumber teks landing: nilai custom dari Pengaturan, atau bawaan yang sama
 * seperti sebelumnya. Dipakai halaman pelanggan sekaligus pratinjau di Pengaturan
 * agar tidak ada dua definisi teks yang bisa berbeda.
 */
export function resolveLandingCopy(profile: Partial<RestaurantProfile>, date = new Date()): LandingCopy {
  const text = (value?: string) => String(value ?? '').trim();
  return {
    greeting: text(profile.landingGreeting) || timeGreeting(date),
    ctaLabel: text(profile.landingCtaLabel) || 'Mulai Pesan',
    promoTitle: text(profile.landingPromoTitle) || 'Promo & info',
    featuredTitle: text(profile.landingFeaturedTitle) || 'Menu andalan',
    reviewTitle: text(profile.landingReviewTitle) || 'Beri ulasan di Google',
    reviewNote: text(profile.googleReviewText) || 'Bagikan pengalaman makanmu.',
    footerNote: text(profile.landingFooterNote) || null,
  };
}

/**
 * Menu andalan sesuai pilihan Pengaturan (urutan dipertahankan). Bila belum ada
 * pilihan, kembali ke perilaku lama: menu bergambar pertama yang tersedia.
 */
export function resolveFeaturedMenus(menuItems: MenuItem[], ids?: string[], limit = 8): MenuItem[] {
  const byId = new Map(menuItems.map((item) => [item.id, item]));
  const picked = (ids || [])
    .map((id) => byId.get(id))
    .filter((item): item is MenuItem => Boolean(item) && item!.isAvailable !== false)
    .slice(0, limit);
  if (picked.length) return picked;
  return menuItems.filter((item) => item.isAvailable !== false && Boolean(item.image)).slice(0, limit);
}

export interface HeroPhoto { key: string; src: string; alt: string }

/**
 * Foto hero bergilir: foto custom dulu, lalu foto menu yang dipilih di Pengaturan.
 * Bila belum ada pilihan, pakai beberapa menu bergambar (bakso lebih dulu) agar
 * hero tidak pernah kosong. Harga tidak ikut: hero hanya suasana, bukan katalog.
 */
export function resolveHeroPhotos(profile: Partial<RestaurantProfile>, menuItems: MenuItem[], limit = 6): HeroPhoto[] {
  const custom = (profile.landingHeroImages || [])
    .map((src) => String(src || '').trim())
    .filter((src) => /^https:\/\//i.test(src) || src.startsWith('/'))
    .map((src, i) => ({ key: `c${i}-${src}`, src, alt: '' }));
  const byId = new Map(menuItems.map((item) => [item.id, item]));
  const chosen = (profile.landingHeroMenuIds || [])
    .map((id) => byId.get(id))
    .filter((item): item is MenuItem => Boolean(item?.image))
    .map((item) => ({ key: `m-${item.id}`, src: item.image as string, alt: item.name }));
  const picked = [...custom, ...chosen];
  if (picked.length) return picked.slice(0, limit);
  const withPhoto = menuItems.filter((item) => item.isAvailable !== false && Boolean(item.image));
  const ordered = [...withPhoto.filter((item) => item.category === 'BAKSO'), ...withPhoto.filter((item) => item.category !== 'BAKSO')];
  const seen = new Set<string>();
  return ordered
    .filter((item) => (seen.has(item.image as string) ? false : (seen.add(item.image as string), true)))
    .slice(0, Math.min(limit, 4))
    .map((item) => ({ key: `a-${item.id}`, src: item.image as string, alt: item.name }));
}
