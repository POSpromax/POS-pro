import 'dotenv/config';
import { createPublicServiceRequest, handleStaffServiceRequests } from './src/server/serviceRequests';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { getSupabaseAdmin } from './src/server/supabaseAdmin';
import { handlePinLogin } from './src/server/pinLogin';
import { pinAttemptBlockedFor, recordPinFailure, clearPinFailures } from './src/server/pinRateLimit';
import { handleStaffRequest } from './src/server/staffManagement';
import { handleAttendanceRequest } from './src/server/attendanceManagement';
import { handleHrRequest } from './src/server/hrManagement';
import { handleScheduleRequest } from './src/server/scheduleManagement';
import { handleHrNotificationDeviceRequest, handleHrNotificationRequest } from './src/server/hrNotifications';
import { handleAttendanceLocationRequest } from './src/server/attendanceLocations';
import { handleOrderRequest } from './src/server/orderManagement';
import { handleAccountingRequest } from './src/server/accountingManagement';
import { handleResolveMaps } from './src/server/resolveMaps';
import { handleShiftRequest } from './src/server/shiftManagement';
import { getPublicCatalog } from './src/server/publicCatalog';
import { getPublicSelfOrderStatus } from './src/server/publicSelfOrderStatus';
import { handleCloudinarySign } from './src/server/cloudinarySign';
import { handleTableSessionRequest } from './src/server/tableSession';
import { handleCondimentAvailabilityRequest } from './src/server/condimentAvailability';
import { handleMenuAvailabilityRequest } from './src/server/menuAvailability';
import { handleBranchRequest } from './src/server/branchManagement';
import { handleDataResetRequest } from './src/server/dataReset';
import { handleTransactionPurgeRequest } from './src/server/transactionPurge';
import {
  handleIncomingMerchantWebhook,
  handleMerchantIntegrationRequest,
} from './src/server/merchantOpenPlatform';

async function startServer() {
  const app = express();
  const PORT = parseInt(process.env.PORT || '3000', 10);

  // Di belakang Traefik: ambil IP klien asli dari X-Forwarded-For hop pertama.
  // Nilai 1 (bukan true) supaya klien tidak bisa memalsukan rantai proxy sendiri.
  app.set('trust proxy', 1);

  app.use(express.json({
    verify: (req, _res, buf) => {
      (req as any).rawBody = buf.toString('utf8');
    },
  }));

  // Health check endpoint
  app.get('/api/health', (_req, res) => {
    // Supabase menentukan hidup-matinya sistem: tanpa itu kasir tidak bisa
    // login, memesan, atau membaca shift.
    const required = {
      supabaseUrl: Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
      supabasePublicKey: Boolean(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY),
      supabaseServerKey: Boolean(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
    };
    // Sejak migration 075 semua unggahan media (selfie, lampiran izin, foto
    // menu, branding, avatar) memakai Supabase Storage VPS. Kredensial
    // Cloudinary lama hanya untuk membaca URL lama — bukan syarat kesiapan,
    // jadi jangan laporkan sistem "degraded" hanya karena ini kosong.
    const legacy = {
      cloudinaryCredentials: Boolean(process.env.CLOUDINARY_URL || (process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET && process.env.CLOUDINARY_CLOUD_NAME))
    };
    const ready = Object.values(required).every(Boolean);
    res.status(ready ? 200 : 503);
    res.json({
      status: ready ? 'ready' : 'configuration_required',
      checks: { ...required, ...legacy },
      mediaStorage: 'supabase-storage',
    });
  });

  // Tanpa route ini, unggah foto di localhost jatuh ke SPA fallback dan
  // fotonya hanya jadi blob sementara yang hilang saat halaman dimuat ulang.
  app.post('/api/cloudinary-sign', async (req, res) => {
    try {
      const result = await handleCloudinarySign(
        'POST',
        req.header('Authorization') || '',
        req.body || {},
      );
      res.status(result.status).json(result.data);
    } catch (err) {
      console.error('[CLOUDINARY SIGN ERROR]:', err);
      res.status(503).json({ error: 'Layanan media belum dikonfigurasi' });
    }
  });

  app.post('/api/auth/pin-login', async (req, res) => {
    try {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const branchId = (req.body || {}).branchId;
      const blockedFor = pinAttemptBlockedFor(ip, branchId);
      if (blockedFor > 0) {
        return res.status(429).json({
          error: `Terlalu banyak percobaan PIN. Coba lagi dalam ${blockedFor} detik.`,
        });
      }
      const admin = getSupabaseAdmin();
      const payload = req.body || {};
      const result = await handlePinLogin(payload, admin);
      // Hanya kegagalan autentikasi (4xx) yang dihitung. 5xx adalah masalah server,
      // bukan tebakan PIN, dan tidak boleh ikut memblokir kasir yang sah.
      if (result.status >= 400 && result.status < 500) recordPinFailure(ip, branchId);
      else if (result.status < 400) clearPinFailures(ip, branchId);
      res.status(result.status).json(result.data);
    } catch (err) {
      console.error('[PIN LOGIN EXPRESS ERROR]:', err);
      res.status(503).json({ error: err instanceof Error ? err.message : 'Server autentikasi belum dikonfigurasi' });
    }
  });

  app.all('/api/staff', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleStaffRequest(req.method, req.body || {}, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server staff belum dikonfigurasi' });
    }
  });

  app.all('/api/attendance', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleAttendanceRequest(req.method, req.method === 'GET' ? req.query : (req.body || {}), accessToken, admin);
      res.status(result.status).json(result.data);
    } catch (error) {
      console.error('[ATTENDANCE]', error instanceof Error ? error.message : error);
      res.status(503).json({ error: 'Server absensi sedang sibuk. Coba lagi sebentar.' });
    }
  });

  app.all('/api/hr', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleHrRequest(req.method, req.method === 'GET' ? req.query : (req.body || {}), accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server HR belum dikonfigurasi' });
    }
  });

  app.all('/api/attendance-locations', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleAttendanceLocationRequest(req.method, req.method === 'GET' ? req.query : (req.body || {}), accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server absensi belum dikonfigurasi' });
    }
  });

  app.all('/api/hr-notifications/device', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const result = await handleHrNotificationDeviceRequest(
        req.method,
        req.method === 'GET' ? req.query as Record<string, unknown> : (req.body || {}),
        { accessToken: authorization.startsWith('Bearer ') ? authorization.slice(7) : '', deviceToken: String(req.header('X-Device-Token') || '') },
        admin,
      );
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server notifikasi belum dikonfigurasi' });
    }
  });

  app.all('/api/hr-notifications', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleHrNotificationRequest(req.method, req.method === 'GET' ? req.query : (req.body || {}), accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server notifikasi belum dikonfigurasi' });
    }
  });

  app.all('/api/schedule', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleScheduleRequest(req.method, req.method === 'GET' ? req.query : (req.body || {}), accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server jadwal belum dikonfigurasi' });
    }
  });

  app.all('/api/orders', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const payload = req.method === 'GET' ? req.query : (req.body || {});
      const result = await handleOrderRequest(req.method, payload, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server pesanan belum dikonfigurasi' });
    }
  });

  app.all('/api/accounting', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const payload = req.method === 'GET' ? req.query : (req.body || {});
      const result = await handleAccountingRequest(req.method, payload, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server akuntansi belum dikonfigurasi' });
    }
  });

  app.post('/api/resolve-maps', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleResolveMaps(req.method, accessToken, req.body || {}, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server belum dikonfigurasi' });
    }
  });

  app.all('/api/shifts', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const payload = req.method === 'GET' ? req.query : (req.body || {});
      const result = await handleShiftRequest(req.method, payload, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server shift belum dikonfigurasi' });
    }
  });

  app.all('/api/branches', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleBranchRequest(req.method, req.body || {}, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server cabang belum dikonfigurasi' });
    }
  });

  app.post('/api/data-reset', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleDataResetRequest(req.method, req.body || {}, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server reset data belum dikonfigurasi' });
    }
  });

  app.post('/api/transaction-purge', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleTransactionPurgeRequest(req.method, req.body || {}, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server purge transaksi belum dikonfigurasi' });
    }
  });

  app.get('/api/public-catalog', async (req, res) => {
    try {
      // Katalog publik sama untuk SEMUA pelanggan di satu outlet dan jarang
      // berubah. Tanpa cache, tiap perangkat yang memindai QR menarik ulang
      // katalog langsung dari Supabase.
      const result = await getPublicCatalog(String(req.query.branchId || ''), getSupabaseAdmin(), String(req.query.tenantId || '') || undefined, String(req.query.branchCode || '') || undefined);
      if (result.status === 200) res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Katalog self-order belum tersedia' });
    }
  });

  app.get('/api/public-status', async (req, res) => {
    try {
      // Endpoint ini dipanggil TIAP 15 DETIK oleh setiap perangkat pelanggan yang
      // membuka halaman self-order, dan setiap panggilan menjalankan enam query
      // termasuk join resep + bahan baku. Tanpa cache, 50 pelanggan serentak
      // berarti 200 panggilan per menit ke Supabase; dengan cache tepi, semuanya
      // berbagi satu hasil dan hanya menyisakan 4 panggilan per menit per outlet.
      // Keterlambatan 15 detik aman: klaim meja dan stok tetap divalidasi atomik
      // saat POST order, bukan bergantung pada polling ini.
      const result = await getPublicSelfOrderStatus(
        String(req.query.branchId || ''),
        getSupabaseAdmin(),
        String(req.query.branchCode || '') || undefined,
      );
      if (result.status === 200) res.setHeader('Cache-Control', 'public, max-age=3, s-maxage=5, stale-while-revalidate=10');
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Status self-order belum tersedia' });
    }
  });

  // Panggil pelayan dari HP pelanggan. Batas per IP mencegah spam massal;
  // dedupe per meja ada di createPublicServiceRequest.
  const serviceCallHits = new Map<string, number[]>();
  app.post('/api/public-service-request', async (req, res) => {
    try {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const now = Date.now();
      const hits = (serviceCallHits.get(ip) || []).filter((t) => now - t < 60_000);
      if (hits.length >= 6) return res.status(429).json({ error: 'Terlalu sering memanggil. Tunggu sebentar.' });
      hits.push(now);
      serviceCallHits.set(ip, hits);
      if (serviceCallHits.size > 5000) serviceCallHits.clear();
      const result = await createPublicServiceRequest(req.body || {}, getSupabaseAdmin());
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Layanan panggil pelayan belum tersedia' });
    }
  });

  app.all('/api/service-requests', async (req, res) => {
    try {
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const payload = req.method === 'GET' ? req.query : (req.body || {});
      const result = await handleStaffServiceRequests(req.method, payload as Record<string, unknown>, accessToken, getSupabaseAdmin());
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Layanan panggil pelayan belum tersedia' });
    }
  });

  app.post('/api/self-order-token', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleTableSessionRequest(req.body || {}, accessToken, admin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server token belum dikonfigurasi' });
    }
  });

  app.post('/api/condiment-availability', async (req, res) => {
    try {
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleCondimentAvailabilityRequest(req.body || {}, accessToken, getSupabaseAdmin());
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Status topping belum dapat disimpan. Coba lagi.' });
    }
  });

  app.post('/api/menu-availability', async (req, res) => {
    try {
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const result = await handleMenuAvailabilityRequest(req.body || {}, accessToken, getSupabaseAdmin());
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Status menu belum dapat disimpan. Coba lagi.' });
    }
  });

  app.all('/api/merchant-integrations', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const authorization = req.header('Authorization') || '';
      const accessToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const payload = req.method === 'GET' ? req.query : (req.body || {});
      const origin = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'pos.ggsupply.id'}`;
      const result = await handleMerchantIntegrationRequest(req.method, payload as Record<string, any>, accessToken, admin, origin);
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server integrasi merchant belum dikonfigurasi' });
    }
  });

  app.post('/api/webhooks/merchants/:platform', async (req, res) => {
    try {
      const admin = getSupabaseAdmin();
      const rawBody = typeof (req as any).rawBody === 'string'
        ? (req as any).rawBody
        : JSON.stringify(req.body || {});
      const headers: Record<string, string | undefined> = {};
      Object.entries(req.headers).forEach(([k, v]) => {
        headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      });
      const result = await handleIncomingMerchantWebhook(
        String(req.params.platform || ''),
        rawBody,
        headers,
        req.query.branchId ? String(req.query.branchId) : undefined,
        admin,
      );
      res.status(result.status).json(result.data);
    } catch {
      res.status(503).json({ error: 'Server webhook merchant belum dikonfigurasi' });
    }
  });

  app.post('/api/push-notify', (_req, res) => {
    res.status(501).json({error: 'Push notification adapter belum dikonfigurasi'});
  });

  app.get('/api/sync/status', (_req, res) => {
    res.json({
      status: 'ready',
      realtimeChannels: ['orders', 'operations', 'shift'],
      openPlatformAdapters: {
        GRABFOOD: Boolean(process.env.GRABFOOD_WEBHOOK_SECRET),
        SHOPEEFOOD: Boolean(process.env.SHOPEEFOOD_WEBHOOK_SECRET),
        GOFOOD: Boolean(process.env.GOFOOD_WEBHOOK_SECRET),
      },
    });
  });

  // Vite middleware for development vs static serve for production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Nusantara POS & Resto full-stack server active on http://0.0.0.0:${PORT}`);
  });
}

startServer();
