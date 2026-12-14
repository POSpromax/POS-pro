import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.pospro.terminal',
  appName: 'POS-PRO',
  webDir: 'dist',
  // MODE A — shell tipis memuat web produksi (VPS, database db-pos.ggsupply.id);
  // fitur/UX auto-update tanpa build APK ulang. JANGAN arahkan ke
  // pos-pro-eight.vercel.app: deployment itu masih memakai Supabase cloud lama,
  // sehingga data di APK tampak hilang. Untuk offline/bundel lokal, hapus blok server.
  server: {
    url: 'https://pos.ggsupply.id',
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    // Debug: bisa di-inspect via chrome://inspect. RELEASE harus false.
    webContentsDebuggingEnabled: true,
  },
};

export default config;
