import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AssetRecoveryBoundary} from './components/System/AssetRecoveryBoundary.tsx';
import {installAssetVersionRecovery} from './utils/versionRecovery.ts';
import {supabaseMisconfigured} from './lib/runtimeEnv.ts';
import './index.css';

installAssetVersionRecovery();

// Deployment Vercel (pos-pro-eight.vercel.app) masih memakai Supabase cloud
// lama; absen dan pesanan yang dibuat di sana tidak masuk ke data produksi.
// Tab yang sudah terbuka dipindahkan ke alamat produksi (VPS).
if (typeof window !== 'undefined' && /\.vercel\.app$/i.test(window.location.hostname)) {
  window.location.replace(`https://pos.ggsupply.id${window.location.pathname}${window.location.search}${window.location.hash}`);
}

const root = createRoot(document.getElementById('root')!);

// Gagal TERTUTUP. Build produksi tanpa konfigurasi Supabase akan berjalan dalam
// mode demo dengan PIN tertanam dan tanpa autentikasi. Lebih baik terminal tidak
// menyala sama sekali daripada menyala dengan pintu terbuka.
if (supabaseMisconfigured) {
  root.render(
    <div style={{minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px', fontFamily: 'system-ui, sans-serif', background: '#fff7ed'}}>
      <div style={{maxWidth: '32rem', textAlign: 'center'}}>
        <h1 style={{fontSize: '1.25rem', fontWeight: 700, color: '#9a3412', margin: '0 0 12px'}}>
          Terminal tidak dapat dijalankan
        </h1>
        <p style={{color: '#7c2d12', lineHeight: 1.6, margin: '0 0 12px'}}>
          Konfigurasi Supabase tidak ikut ter-build, sehingga terminal ini tidak dapat
          memverifikasi PIN ke server. Terminal sengaja dihentikan agar tidak berjalan
          tanpa autentikasi.
        </p>
        <p style={{color: '#9a3412', fontSize: '0.875rem', lineHeight: 1.6, margin: 0}}>
          Isi <strong>VITE_SUPABASE_URL</strong> dan <strong>VITE_SUPABASE_PUBLISHABLE_KEY</strong>
          {' '}sebagai <strong>Build Args</strong> (bukan environment runtime), lalu bangun ulang.
        </p>
      </div>
    </div>,
  );
} else {
  root.render(
    <StrictMode>
      <AssetRecoveryBoundary>
        <App />
      </AssetRecoveryBoundary>
    </StrictMode>,
  );
}
