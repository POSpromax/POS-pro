const readPublicEnv = (name: keyof ImportMetaEnv): string => {
  const value = import.meta.env[name];
  return typeof value === 'string' ? value.trim() : '';
};

export const runtimeEnv = Object.freeze({
  supabaseUrl: readPublicEnv('VITE_SUPABASE_URL'),
  supabasePublishableKey: readPublicEnv('VITE_SUPABASE_PUBLISHABLE_KEY'),
  cloudinaryCloudName: readPublicEnv('VITE_CLOUDINARY_CLOUD_NAME'),
});

export const cloudReadiness = Object.freeze({
  supabase: Boolean(runtimeEnv.supabaseUrl && runtimeEnv.supabasePublishableKey),
  cloudinary: Boolean(runtimeEnv.cloudinaryCloudName),
});

/**
 * Build produksi WAJIB membawa konfigurasi Supabase.
 *
 * Tanpa VITE_SUPABASE_URL dan VITE_SUPABASE_PUBLISHABLE_KEY saat build,
 * aplikasi tidak berhenti — ia DIAM-DIAM jatuh ke mode demo: PIN tertanam
 * (OWNER 123456, ADMIN 222222, dst.) dan isSessionValidated bernilai benar
 * sejak awal tanpa autentikasi sama sekali. Satu-satunya tandanya adalah
 * lencana kecil berubah dari "Cloud Auth" menjadi "Offline Mode".
 *
 * Terminal kasir tidak boleh gagal ke arah TERBUKA. Build produksi yang
 * kehilangan konfigurasinya harus berhenti dan mengatakannya, bukan membuka
 * akses pemilik kepada siapa pun yang menebak enam digit yang sudah publik.
 *
 * Mode demo tetap berguna saat pengembangan, jadi hanya build produksi yang
 * ditolak. Selama build args terisi — keadaan hari ini — tidak ada yang
 * berubah sama sekali.
 */
export const demoModeAllowed = !import.meta.env.PROD;

/** Build produksi yang kehilangan konfigurasi Supabase: tolak berjalan. */
export const supabaseMisconfigured = !cloudReadiness.supabase && !demoModeAllowed;
