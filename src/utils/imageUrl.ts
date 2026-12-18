export function optimizeCloudinaryImage(url: string, width: number): string {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes('/image/upload/')) return url;
  const marker = '/image/upload/';
  const safeWidth = Math.max(64, Math.min(1600, Math.round(width)));
  return url.replace(marker, `${marker}f_auto,q_auto:eco,c_limit,w_${safeWidth},dpr_auto/`);
}

/**
 * Kompresi agresif khusus gambar background / hero / banner di Landing Page Self-Order:
 * - Format modern otomatis (AVIF/WebP via f_auto) + kompresi hemat kuota (q_auto:low)
 * - Batasi dpr_1.0 agar HP layar 3x DPR tidak mengunduh gambar 2700px+ (hemat 75-90% bandwidth)
 * - Juga mengompres parameter URL Unsplash bila dipakai sebagai wallpaper/hero.
 */
export function optimizeLandingBackgroundImage(url: string, width = 600): string {
  if (!url) return url;
  const safeWidth = Math.max(120, Math.min(720, Math.round(width)));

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
