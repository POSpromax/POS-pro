/**
 * Utilitas URL gambar. Nama fungsi dipertahankan (optimizeCloudinaryImage)
 * karena dipakai puluhan komponen, tetapi sejak migrasi 075 media disimpan di
 * Supabase Storage VPS — sehingga URL Storage juga ikut ditransformasi ke
 * endpoint render (imgproxy) agar thumbnail tidak mengunduh file asli.
 */

const STORAGE_OBJECT_PATH = '/storage/v1/object/public/';
const STORAGE_RENDER_PATH = '/storage/v1/render/image/public/';

interface SupabaseRenderOptions {
  width: number;
  quality?: number;
  height?: number;
  format?: 'webp' | 'avif';
  resize?: 'cover' | 'contain' | 'fill';
}

/**
 * Ubah URL public Supabase Storage menjadi URL render (imgproxy) bila
 * memungkinkan. Mengembalikan null untuk URL non-Storage, URL bertanda tangan
 * (query token adalah bagian dari izin), atau URL yang tidak valid.
 */
function toSupabaseRenderUrl(rawUrl: string, options: SupabaseRenderOptions): string | null {
  try {
    const parsed = new URL(rawUrl);
    // URL signed tidak boleh diubah query-nya karena token tanda tangan ikut rusak.
    if (parsed.searchParams.has('token')) return null;
    const marker = parsed.pathname.includes(STORAGE_OBJECT_PATH)
      ? STORAGE_OBJECT_PATH
      : parsed.pathname.includes(STORAGE_RENDER_PATH)
        ? STORAGE_RENDER_PATH
        : '';
    if (!marker) return null;
    const [prefix, objectPath] = parsed.pathname.split(marker);
    if (!objectPath) return null;
    // GIF animasi tidak diubah ke WebP agar animasinya tidak hilang.
    if (/\.gif$/i.test(objectPath)) return null;

    const safeWidth = Math.max(32, Math.min(1600, Math.round(options.width)));
    const params = new URLSearchParams();
    params.set('width', String(safeWidth));
    if (options.height) {
      params.set('height', String(Math.max(32, Math.min(1600, Math.round(options.height)))));
      params.set('resize', options.resize || 'cover');
    }
    params.set('quality', String(Math.max(30, Math.min(95, Math.round(options.quality ?? 70)))));
    if (options.format) params.set('format', options.format);
    return `${parsed.origin}${prefix}${STORAGE_RENDER_PATH}${objectPath}?${params.toString()}`;
  } catch {
    return null;
  }
}

export function optimizeCloudinaryImage(url: string, width: number): string {
  if (!url) return url;
  const safeWidth = Math.max(64, Math.min(1600, Math.round(width)));

  // Media VPS (Supabase Storage): minta varian WebP seukuran kebutuhan.
  // Contoh: logo 2,7 MB → 96px WebP ±4 KB (hemat >99% egress).
  const storageThumb = toSupabaseRenderUrl(url, {
    width: safeWidth,
    quality: 70,
    format: 'webp',
  });
  if (storageThumb) return storageThumb;

  if (!url.includes('res.cloudinary.com') || !url.includes('/image/upload/')) return url;
  const marker = '/image/upload/';
  return url.replace(marker, `${marker}f_auto,q_auto:eco,c_limit,w_${safeWidth},dpr_auto/`);
}

/**
 * Kompresi agresif khusus gambar background / hero / banner di Landing Page Self-Order:
 * - Format modern otomatis + kompresi hemat kuota
 * - Batasi lebar agar HP layar 3x DPR tidak mengunduh gambar 2700px+ (hemat 75-90% bandwidth)
 * - Juga mengompres parameter URL Unsplash bila dipakai sebagai wallpaper/hero.
 */
export function optimizeLandingBackgroundImage(url: string, width = 600): string {
  if (!url) return url;
  const safeWidth = Math.max(120, Math.min(720, Math.round(width)));

  // Hero/banner yang tersimpan di Supabase Storage VPS.
  const storageHero = toSupabaseRenderUrl(url, {
    width: safeWidth,
    quality: 55,
    format: 'webp',
  });
  if (storageHero) return storageHero;

  if (url.includes('res.cloudinary.com') && url.includes('/image/upload/')) {
    const marker = '/image/upload/';
    const cleanUrl = url.replace(/\/image\/upload\/f_auto,[^/]+\//, marker);
    return cleanUrl.replace(marker, `${marker}f_auto,q_auto:low,c_limit,w_${safeWidth},dpr_1.0/`);
  }

  if (url.includes('images.unsplash.com')) {
    try {
      const parsed = new URL(url);
      parsed.searchParams.set('w', String(safeWidth));
      parsed.searchParams.set('q', '55');
      parsed.searchParams.set('auto', 'format');
      parsed.searchParams.set('fit', 'crop');
      return parsed.toString();
    } catch {
      return url;
    }
  }

  return url;
}
