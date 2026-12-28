import React, { useCallback, useEffect, useState } from 'react';
import {
  Bike,
  Check,
  Copy,
  Link2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Wand2,
  KeyRound,
  Radio,
  Trash2,
  CircleCheck,
  Circle,
} from 'lucide-react';
import type { Branch, MenuItem, OnlineMerchantChannel } from '../../types/pos';
import { ONLINE_MERCHANT_CHANNELS, ONLINE_MERCHANT_META } from '../../utils/merchantChannel';
import {
  autoMapBranchMerchantMenus,
  getBranchMerchantIntegrations,
  saveBranchMerchantIntegration,
  saveBranchMerchantMenuMapping,
  simulateBranchMerchantOrder,
  generateMerchantWebhookSecret,
  saveMerchantSecrets,
  clearMerchantWebhookSecret,
  testMerchantWebhook,
  type MerchantWebhookTestResult,
  type MerchantIntegrationConfigItem,
  type MerchantIntegrationOverview,
} from '../../services/merchantIntegrationService';

interface MerchantOpenPlatformPanelProps {
  currentBranch: Branch;
  menuItems: MenuItem[];
  cloudMode: boolean;
  onShowToast: (title: string, message: string) => void;
}

const PORTAL_GUIDES: Record<OnlineMerchantChannel, { portal: string; authNote: string }> = {
  GRABFOOD: {
    portal: 'developer.grab.com (GrabFood Partner API)',
    authNote: 'OAuth 2.0 Client Credentials + X-Grab-Signature HMAC-SHA256',
  },
  SHOPEEFOOD: {
    portal: 'Jalur ShopeeFood POS Partner (via AM ShopeeFood)',
    authNote: 'Partner ID/Key Food + X-Shopee-Signature HMAC-SHA256',
  },
  GOFOOD: {
    portal: 'developer.gobiz.co.id (GoBiz / GoTo Partner API)',
    authNote: 'OAuth 2.0 GoBiz + X-Go-Signature HMAC-SHA256',
  },
};

const DEFAULT_CONFIGS: Record<OnlineMerchantChannel, MerchantIntegrationConfigItem> = {
  GRABFOOD: {
    platform: 'GRABFOOD',
    externalStoreId: '',
    clientId: '',
    isEnabled: false,
    connectionStatus: 'NOT_CONFIGURED',
    autoAcceptOrders: true,
    syncStockEnabled: true,
    syncKitchenReady: true,
    storeOnlineStatus: 'OPEN',
    platformFeePercent: 20,
    markupPercent: 20,
    webhookSecretConfigured: false,
    oauthCredentialsConfigured: false,
    lastWebhookAt: null,
    lastError: null,
  },
  SHOPEEFOOD: {
    platform: 'SHOPEEFOOD',
    externalStoreId: '',
    clientId: '',
    isEnabled: false,
    connectionStatus: 'NOT_CONFIGURED',
    autoAcceptOrders: true,
    syncStockEnabled: true,
    syncKitchenReady: true,
    storeOnlineStatus: 'OPEN',
    platformFeePercent: 20,
    markupPercent: 20,
    webhookSecretConfigured: false,
    oauthCredentialsConfigured: false,
    lastWebhookAt: null,
    lastError: null,
  },
  GOFOOD: {
    platform: 'GOFOOD',
    externalStoreId: '',
    clientId: '',
    isEnabled: false,
    connectionStatus: 'NOT_CONFIGURED',
    autoAcceptOrders: true,
    syncStockEnabled: true,
    syncKitchenReady: true,
    storeOnlineStatus: 'OPEN',
    platformFeePercent: 20,
    markupPercent: 20,
    webhookSecretConfigured: false,
    oauthCredentialsConfigured: false,
    lastWebhookAt: null,
    lastError: null,
  },
};

export const MerchantOpenPlatformPanel: React.FC<MerchantOpenPlatformPanelProps> = ({
  currentBranch,
  menuItems,
  cloudMode,
  onShowToast,
}) => {
  const [selectedPlatform, setSelectedPlatform] = useState<OnlineMerchantChannel>('GRABFOOD');
  const [overview, setOverview] = useState<MerchantIntegrationOverview | null>(null);
  const [drafts, setDrafts] = useState<Record<OnlineMerchantChannel, MerchantIntegrationConfigItem>>(DEFAULT_CONFIGS);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<{ platform: OnlineMerchantChannel; value: string } | null>(null);
  const [secretInputs, setSecretInputs] = useState<{ webhookSecret: string; clientSecret: string }>({ webhookSecret: '', clientSecret: '' });
  const [testResults, setTestResults] = useState<Partial<Record<OnlineMerchantChannel, MerchantWebhookTestResult>>>({});
  const [skuEdits, setSkuEdits] = useState<Record<string, { sku: string; price: string }>>({});

  const loadOverview = useCallback(async () => {
    if (!cloudMode || !currentBranch.id) return;
    setLoading(true);
    try {
      const data = await getBranchMerchantIntegrations(currentBranch.id);
      setOverview(data);
      const nextDrafts = { ...DEFAULT_CONFIGS };
      for (const item of data.integrations) {
        nextDrafts[item.platform] = item;
      }
      setDrafts(nextDrafts);
    } catch (error) {
      onShowToast(
        'Open Platform Belum Dimuat',
        error instanceof Error ? error.message : 'Gagal membaca konfigurasi integrasi merchant.',
      );
    } finally {
      setLoading(false);
    }
  }, [cloudMode, currentBranch.id, onShowToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const activeConfig = drafts[selectedPlatform];
  const activeMeta = ONLINE_MERCHANT_META[selectedPlatform];
  const originFallback = typeof window !== 'undefined' ? window.location.origin : 'https://pos.ggsupply.id';
  const activeWebhookUrl =
    overview?.webhookUrls?.[selectedPlatform]
    || `${originFallback}/api/webhooks/merchants/${selectedPlatform.toLowerCase()}?branchId=${currentBranch.id}`;

  const updateDraft = (patch: Partial<MerchantIntegrationConfigItem>) => {
    setDrafts((prev) => ({
      ...prev,
      [selectedPlatform]: { ...prev[selectedPlatform], ...patch },
    }));
  };

  const handleCopyWebhook = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      onShowToast('URL Webhook Disalin', 'Tempelkan URL ini pada portal developer saat akun API siap.');
      window.setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      onShowToast('Salin Manual', url);
    }
  };

  const runSecretAction = async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      await fn();
      await loadOverview();
    } catch (error) {
      onShowToast('Kredensial Gagal Diproses', error instanceof Error ? error.message : 'Coba lagi beberapa saat.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateSecret = () => runSecretAction('secret-generate', async () => {
    if (activeConfig.webhookSecretSource === 'BRANCH'
      && !window.confirm(`Buat secret baru untuk ${activeMeta.shortLabel}? Secret lama langsung tidak berlaku, dan portal partner harus diperbarui.`)) return;
    const res = await generateMerchantWebhookSecret(currentBranch.id, selectedPlatform);
    if (res.webhookSecret) setRevealedSecret({ platform: selectedPlatform, value: res.webhookSecret });
    onShowToast('Secret Dibuat', 'Salin sekarang dan tempel di portal partner. Secret hanya ditampilkan sekali.');
  });

  const handleSaveSecrets = () => runSecretAction('secret-save', async () => {
    await saveMerchantSecrets(currentBranch.id, selectedPlatform, {
      webhookSecret: secretInputs.webhookSecret.trim() || undefined,
      clientSecret: secretInputs.clientSecret.trim() || undefined,
    });
    setSecretInputs({ webhookSecret: '', clientSecret: '' });
    onShowToast('Kredensial Tersimpan', `Kredensial ${activeMeta.shortLabel} tersimpan aman di server (tidak terbaca dari perangkat).`);
  });

  const handleClearSecret = () => runSecretAction('secret-clear', async () => {
    if (!window.confirm(`Hapus webhook secret ${activeMeta.shortLabel} cabang ini? Order dari platform akan ditolak sampai secret diisi lagi.`)) return;
    await clearMerchantWebhookSecret(currentBranch.id, selectedPlatform);
    setRevealedSecret(null);
    onShowToast('Secret Dihapus', `Webhook ${activeMeta.shortLabel} cabang ini kini menolak order.`);
  });

  const handleTestWebhook = async () => {
    setBusyAction('webhook-test');
    try {
      const res = await testMerchantWebhook(currentBranch.id, selectedPlatform);
      setTestResults((prev) => ({ ...prev, [selectedPlatform]: res }));
      onShowToast(
        res.ok ? 'Webhook Terhubung' : 'Webhook Gagal',
        res.ok
          ? `PING bertanda tangan diterima server dalam ${res.latencyMs} ms.`
          : `HTTP ${res.httpStatus || '-'}: ${res.error || String((res.response as any)?.error || 'tidak ada balasan PONG')}`,
      );
    } catch (error) {
      onShowToast('Tes Webhook Gagal', error instanceof Error ? error.message : 'Server tidak merespons.');
    } finally {
      setBusyAction(null);
    }
  };

  const activeTest = testResults[selectedPlatform];
  const mappedCount = (overview?.mappings || []).filter((m) => m.platform === selectedPlatform && m.isActive).length;
  const setupSteps: Array<{ label: string; done: boolean }> = [
    { label: 'Webhook secret dibuat / diisi', done: Boolean(activeConfig.webhookSecretConfigured) },
    { label: 'URL & secret didaftarkan di portal partner', done: Boolean(activeConfig.lastWebhookAt) },
    { label: 'Store / Merchant ID diisi', done: Boolean(activeConfig.externalStoreId) },
    { label: 'Menu dipetakan ke SKU platform', done: mappedCount > 0 },
    { label: 'Tes webhook berhasil (PING → PONG)', done: Boolean(activeTest?.ok) },
    { label: 'Integrasi diaktifkan', done: activeConfig.isEnabled },
  ];

  const handleSaveConfig = async () => {
    if (!cloudMode) {
      onShowToast('Mode Cloud Diperlukan', 'Konfigurasi Open Platform disimpan di server cloud/VPS.');
      return;
    }
    setBusyAction('SAVE');
    try {
      await saveBranchMerchantIntegration(currentBranch.id, activeConfig);
      await loadOverview();
      onShowToast(
        'Konfigurasi Tersimpan',
        `Pengaturan ${activeMeta.fullLabel} untuk ${currentBranch.name} berhasil diperbarui.`,
      );
    } catch (error) {
      onShowToast('Gagal Menyimpan', error instanceof Error ? error.message : 'Konfigurasi gagal disimpan.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAutoMap = async () => {
    if (!cloudMode) return;
    setBusyAction('AUTOMAP');
    try {
      const res = await autoMapBranchMerchantMenus(
        currentBranch.id,
        selectedPlatform,
        activeConfig.markupPercent || 20,
        500,
      );
      await loadOverview();
      onShowToast(
        'Pemetaan SKU Otomatis Selesai',
        `${res.mappedCount} menu dipetakan ke ${activeMeta.fullLabel} (+${activeConfig.markupPercent}% pembulatan Rp 500).`,
      );
    } catch (error) {
      onShowToast('Pemetaan Gagal', error instanceof Error ? error.message : 'Gagal memetakan menu.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateOrder = async () => {
    if (!cloudMode) {
      onShowToast('Mode Cloud Diperlukan', 'Simulator menembak pipeline database & Realtime server.');
      return;
    }
    setBusyAction('SIMULATE');
    try {
      const res = await simulateBranchMerchantOrder(currentBranch.id, selectedPlatform);
      await loadOverview();
      onShowToast(
        `Simulasi ${activeMeta.fullLabel} Berhasil!`,
        `Order ${res.orderNumber} (#${res.shortOrderCode} · Rp ${res.grossTotal.toLocaleString('id-ID')}) langsung terkirim ke Kasir & Kitchen Monitor!`,
      );
    } catch (error) {
      onShowToast('Simulasi Gagal', error instanceof Error ? error.message : 'Gagal menjalankan simulasi pesanan.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSingleMapping = async (menu: MenuItem) => {
    const existing = overview?.mappings.find(
      (m) => m.platform === selectedPlatform && m.menuItemId === menu.id,
    );
    const edit = skuEdits[menu.id];
    const sku = (edit?.sku ?? existing?.externalItemId ?? '').trim();
    if (!sku) {
      onShowToast('SKU Kosong', `Isi kode SKU/Item ID ${activeMeta.shortLabel} untuk ${menu.name}.`);
      return;
    }
    const priceNum = Number(edit?.price ?? existing?.platformPrice ?? menu.price);
    setBusyAction(`MAP:${menu.id}`);
    try {
      await saveBranchMerchantMenuMapping(currentBranch.id, {
        platform: selectedPlatform,
        menuItemId: menu.id,
        externalItemId: sku,
        externalItemName: menu.name,
        platformPrice: Number.isFinite(priceNum) && priceNum >= 0 ? Math.floor(priceNum) : menu.price,
      });
      await loadOverview();
      onShowToast('SKU Tersimpan', `${menu.name} terhubung ke SKU ${sku}.`);
    } catch (error) {
      onShowToast('Gagal Menyimpan SKU', error instanceof Error ? error.message : 'Pemetaan SKU gagal.');
    } finally {
      setBusyAction(null);
    }
  };

  const platformMappings = (overview?.mappings || []).filter((m) => m.platform === selectedPlatform);
  const mappingByMenuId = new Map(platformMappings.map((m) => [m.menuItemId, m]));
  const eligibleMenus = menuItems.filter((m) => !m.isManualPrice);

  return (
    <div className="space-y-4">
      {/* Header Explanation Banner */}
      <div className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-teal-50 p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-700 text-white shadow-sm">
              <Bike className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-black text-slate-900 md:text-base">
                  Open Platform Adapter — GrabMerchant · ShopeeFood · GoFood (GoBiz)
                </h2>
                <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-black text-emerald-800">
                  Plug &amp; Play Ready
                </span>
              </div>
              <p className="mt-1 text-xs font-semibold leading-relaxed text-slate-600">
                Arsitektur webhook HMAC, pemetaan SKU/markup harga, auto-potong stok bahan &amp; kemasan, serta broadcast Realtime ke Kasir + KDS sudah siap. Anda dapat menguji alur penuh menggunakan <strong>Simulator Sandbox</strong> sebelum akun API resmi di masing-masing platform selesai dibuat.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Segarkan
          </button>
        </div>
      </div>

      {/* Platform Selector Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {ONLINE_MERCHANT_CHANNELS.map((platform) => {
          const meta = ONLINE_MERCHANT_META[platform];
          const cfg = drafts[platform];
          const selected = selectedPlatform === platform;
          const mappedCount = (overview?.mappings || []).filter((m) => m.platform === platform).length;
          return (
            <button
              key={platform}
              type="button"
              onClick={() => setSelectedPlatform(platform)}
              className={`rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                selected ? 'ring-2 ring-emerald-600/30 shadow-md bg-white' : 'bg-white/80 hover:bg-white border-slate-200'
              }`}
              style={selected ? { borderColor: meta.activeBorder } : undefined}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-black"
                  style={{ background: meta.badgeBg, color: meta.badgeText, border: `1px solid ${meta.badgeBorder}` }}
                >
                  <Bike className="h-3.5 w-3.5" />
                  {meta.fullLabel}
                </span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                  cfg.connectionStatus === 'CONNECTED'
                    ? 'bg-emerald-100 text-emerald-800'
                    : cfg.connectionStatus === 'SANDBOX_READY'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-slate-100 text-slate-600'
                }`}>
                  {cfg.connectionStatus === 'CONNECTED'
                    ? 'Live API'
                    : cfg.connectionStatus === 'SANDBOX_READY'
                      ? 'Siap Uji'
                      : 'Menunggu Akun API'}
                </span>
              </div>
              <p className="mt-2.5 text-[11px] font-bold text-slate-700">
                Store ID: <span className="font-mono text-slate-900">{cfg.externalStoreId || 'Belum diisi'}</span>
              </p>
              <p className="mt-0.5 text-[11px] font-semibold text-slate-500">
                {mappedCount}/{eligibleMenus.length} menu terpetakan · Komisi {cfg.platformFeePercent}%
              </p>
            </button>
          );
        })}
      </div>

      {/* Active Platform Configuration & Simulator */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-black text-slate-900">
                Konfigurasi Koneksi {activeMeta.fullLabel} — {currentBranch.name}
              </h3>
              <p className="text-[11px] font-semibold text-slate-500">
                Portal: {PORTAL_GUIDES[selectedPlatform].portal} · {PORTAL_GUIDES[selectedPlatform].authNote}
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-black text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={activeConfig.isEnabled}
                onChange={(e) => updateDraft({ isEnabled: e.target.checked })}
                className="h-4 w-4 accent-emerald-600"
              />
              Aktifkan Webhook {activeMeta.shortLabel}
            </label>
          </div>

          {/* Webhook Callback URL */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-500">
                <Link2 className="h-3.5 w-3.5 text-emerald-700" /> Webhook Callback URL (Daftarkan di Portal {activeMeta.shortLabel})
              </span>
              <span className={`text-[10px] font-bold ${activeConfig.webhookSecretConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
                {activeConfig.webhookSecretConfigured ? '✓ Secret Aktif' : '• Secret Belum Diisi'}
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-800">
                {activeWebhookUrl}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyWebhook(activeWebhookUrl)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 cursor-pointer"
              >
                {copiedUrl === activeWebhookUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedUrl === activeWebhookUrl ? 'Tersalin' : 'Salin'}
              </button>
            </div>
          </div>

          {/* Checklist setup */}
          <ol className="grid grid-cols-1 gap-1.5 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2">
            {setupSteps.map((step, idx) => (
              <li key={step.label} className={`flex items-center gap-2 text-[11px] font-bold ${step.done ? 'text-emerald-700' : 'text-slate-500'}`}>
                {step.done ? <CircleCheck className="h-4 w-4 shrink-0" /> : <Circle className="h-4 w-4 shrink-0" />}
                <span>{idx + 1}. {step.label}</span>
              </li>
            ))}
          </ol>

          {/* Kredensial & uji webhook */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-500">
                <KeyRound className="h-3.5 w-3.5 text-emerald-700" /> Kredensial Webhook {activeMeta.shortLabel}
              </span>
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                activeConfig.webhookSecretSource === 'BRANCH' ? 'bg-emerald-100 text-emerald-800'
                  : activeConfig.webhookSecretSource === 'ENV' ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}>
                {activeConfig.webhookSecretSource === 'BRANCH' ? `Secret cabang ${activeConfig.webhookSecretHint || ''}`
                  : activeConfig.webhookSecretSource === 'ENV' ? 'Secret dari env server' : 'Secret belum ada — order ditolak'}
              </span>
            </div>

            {revealedSecret?.platform === selectedPlatform && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                <p className="text-[10px] font-black uppercase text-amber-800">Salin sekarang — hanya ditampilkan sekali</p>
                <div className="mt-1 flex items-center gap-2">
                  <code className="flex-1 break-all rounded-md bg-white px-2 py-1 font-mono text-[11px] font-bold text-slate-900">{revealedSecret.value}</code>
                  <button type="button" onClick={() => void handleCopyWebhook(revealedSecret.value)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 cursor-pointer">
                    {copiedUrl === revealedSecret.value ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedUrl === revealedSecret.value ? 'Tersalin' : 'Salin'}
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-bold text-slate-700">Webhook Secret dari portal (jika partner yang memberi)</span>
                <input type="password" autoComplete="off" value={secretInputs.webhookSecret}
                  onChange={(e) => setSecretInputs((p) => ({ ...p, webhookSecret: e.target.value }))}
                  placeholder={activeConfig.webhookSecretHint ? `Tersimpan ${activeConfig.webhookSecretHint} — isi untuk mengganti` : 'Min. 16 karakter'}
                  className="ui-input w-full text-xs font-bold" />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-bold text-slate-700">Client / Partner Secret</span>
                <input type="password" autoComplete="off" value={secretInputs.clientSecret}
                  onChange={(e) => setSecretInputs((p) => ({ ...p, clientSecret: e.target.value }))}
                  placeholder={activeConfig.clientSecretConfigured ? 'Tersimpan — isi untuk mengganti' : 'Dari akun developer partner'}
                  className="ui-input w-full text-xs font-bold" />
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => void handleGenerateSecret()} disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer">
                <Sparkles className="h-3.5 w-3.5" /> {busyAction === 'secret-generate' ? 'Membuat…' : 'Buat Secret Otomatis'}
              </button>
              <button type="button" onClick={() => void handleSaveSecrets()}
                disabled={busyAction !== null || (!secretInputs.webhookSecret.trim() && !secretInputs.clientSecret.trim())}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer">
                <Save className="h-3.5 w-3.5" /> {busyAction === 'secret-save' ? 'Menyimpan…' : 'Simpan Kredensial'}
              </button>
              <button type="button" onClick={() => void handleTestWebhook()} disabled={busyAction !== null || !activeConfig.webhookSecretConfigured}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-50 cursor-pointer">
                <Radio className="h-3.5 w-3.5" /> {busyAction === 'webhook-test' ? 'Menguji…' : 'Tes Koneksi Webhook'}
              </button>
              {activeConfig.webhookSecretSource === 'BRANCH' && (
                <button type="button" onClick={() => void handleClearSecret()} disabled={busyAction !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer">
                  <Trash2 className="h-3.5 w-3.5" /> Hapus Secret
                </button>
              )}
            </div>

            {activeTest && (
              <p className={`text-[11px] font-bold ${activeTest.ok ? 'text-emerald-700' : 'text-red-700'}`}>
                {activeTest.ok
                  ? `✓ Terhubung: HTTPS → server POS menjawab PONG (${activeTest.latencyMs} ms).`
                  : `✕ Gagal (HTTP ${activeTest.httpStatus || '-'}): ${activeTest.error || String((activeTest.response as any)?.error || 'tidak ada PONG')}`}
              </p>
            )}
            <p className="text-[10px] font-semibold leading-relaxed text-slate-500">
              Secret disimpan per cabang di server dan tidak pernah dikirim balik ke perangkat. Server partner harus menandatangani body dengan HMAC-SHA256 secret ini
              (header <code>X-Webhook-Signature: sha256=&lt;hex&gt;</code>, atau header bawaan platform).
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-700">External Store / Merchant ID</span>
              <input
                type="text"
                value={activeConfig.externalStoreId}
                onChange={(e) => updateDraft({ externalStoreId: e.target.value })}
                placeholder={`Contoh: ${selectedPlatform === 'GRABFOOD' ? 'IDGFSTI00001' : selectedPlatform === 'SHOPEEFOOD' ? '2094812' : 'G-8829104'}`}
                className="ui-input w-full text-xs font-bold"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-700">Client / Partner App ID (Non-Secret)</span>
              <input
                type="text"
                value={activeConfig.clientId}
                onChange={(e) => updateDraft({ clientId: e.target.value })}
                placeholder="Diisi setelah akun developer disetujui"
                className="ui-input w-full text-xs font-bold"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-700">Komisi Platform (%)</span>
              <input
                type="number"
                min={0}
                max={60}
                step={0.5}
                value={activeConfig.platformFeePercent}
                onChange={(e) => updateDraft({ platformFeePercent: Number(e.target.value) || 0 })}
                className="ui-input w-full text-xs font-bold"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-bold text-slate-700">Markup Harga Menu Online (%)</span>
              <input
                type="number"
                min={0}
                max={150}
                step={1}
                value={activeConfig.markupPercent}
                onChange={(e) => updateDraft({ markupPercent: Number(e.target.value) || 0 })}
                className="ui-input w-full text-xs font-bold"
              />
            </label>
          </div>

          <p className="pt-1 text-[12px] font-semibold text-amber-800">Tiga saklar ini baru tersimpan sebagai pilihan. Fungsinya belum berjalan.</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={activeConfig.autoAcceptOrders}
                onChange={(e) => updateDraft({ autoAcceptOrders: e.target.checked })}
                className="accent-emerald-600"
              />
              Auto-Accept Pesanan
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={activeConfig.syncStockEnabled}
                onChange={(e) => updateDraft({ syncStockEnabled: e.target.checked })}
                className="accent-emerald-600"
              />
              Auto Sync Stok Habis
            </label>
            <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={activeConfig.syncKitchenReady}
                onChange={(e) => updateDraft({ syncKitchenReady: e.target.checked })}
                className="accent-emerald-600"
              />
              KDS Ready → Driver
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Secret key dimasukkan khusus di environment VPS Dokploy (tidak pernah tersimpan di browser).
            </span>
            <button
              type="button"
              disabled={busyAction === 'SAVE'}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {busyAction === 'SAVE' ? 'Menyimpan…' : `Simpan ${activeMeta.shortLabel}`}
            </button>
          </div>
        </div>

        {/* Sandbox Simulator Box */}
        <div className="flex flex-col justify-between rounded-2xl border border-amber-200 bg-amber-50/60 p-4 shadow-sm">
          <div className="space-y-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-200/80 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-amber-950">
              <Sparkles className="h-3 w-3" /> Uji Tanpa Akun API
            </span>
            <h3 className="text-sm font-black text-slate-900">
              Simulator Order {activeMeta.fullLabel}
            </h3>
            <p className="text-xs font-semibold leading-relaxed text-slate-600">
              Uji sinkronisasi end-to-end sekarang juga: mengirim simulasi pesanan {activeMeta.fullLabel} menggunakan menu asli <strong>{currentBranch.name}</strong>.
            </p>
            <ul className="space-y-1 text-[11px] font-semibold text-slate-700">
              <li>• Masuk Realtime ke Kasir &amp; Kitchen Monitor (&lt; 1 dtk)</li>
              <li>• Bunyi alarm &amp; Auto-Print tiket dapur tanpa harga</li>
              <li>• Potong stok resep &amp; kemasan Take-Away otomatis</li>
              <li>• Masuk rekonsiliasi Shift &amp; Jurnal {activeMeta.shortLabel}</li>
            </ul>
          </div>
          <button
            type="button"
            disabled={busyAction === 'SIMULATE'}
            onClick={() => void handleSimulateOrder()}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-xs font-black text-white shadow-md hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <Play className="h-4 w-4 text-emerald-400" />
            {busyAction === 'SIMULATE' ? 'Mengirim Pesanan Uji…' : `Kirim Simulasi Order ${activeMeta.shortLabel}`}
          </button>
        </div>
      </div>

      {/* Menu SKU Mapping Table */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-black text-slate-900">
              Pemetaan SKU Menu POS ↔ Katalog {activeMeta.fullLabel}
            </h3>
            <p className="text-[11px] font-semibold text-slate-500">
              Cocokkan kode SKU/Item ID pada aplikasi merchant. Bila SKU belum dipetakan, sistem tetap otomatis mencocokkan berdasarkan nama menu yang sama.
            </p>
          </div>
          <button
            type="button"
            disabled={busyAction === 'AUTOMAP'}
            onClick={() => void handleAutoMap()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-black text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {busyAction === 'AUTOMAP' ? 'Memetakan…' : `Auto-Generate SKU (+${activeConfig.markupPercent}%)`}
          </button>
        </div>

        <div className="mt-3 max-h-72 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-50 text-[10px] font-black uppercase text-slate-500">
              <tr>
                <th className="px-3 py-2">Menu POS</th>
                <th className="px-3 py-2">Harga Dine-In</th>
                <th className="px-3 py-2">SKU / Item ID {activeMeta.shortLabel}</th>
                <th className="px-3 py-2">Harga {activeMeta.shortLabel}</th>
                <th className="px-3 py-2 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {eligibleMenus.slice(0, 40).map((menu) => {
                const mapped = mappingByMenuId.get(menu.id);
                const draft = skuEdits[menu.id];
                const skuVal = draft?.sku ?? mapped?.externalItemId ?? '';
                const priceVal = draft?.price ?? String(mapped?.platformPrice ?? Math.ceil((menu.price * (1 + (activeConfig.markupPercent || 20) / 100)) / 500) * 500);
                return (
                  <tr key={menu.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2 font-bold text-slate-900">{menu.name}</td>
                    <td className="px-3 py-2 font-mono text-slate-600">Rp {menu.price.toLocaleString('id-ID')}</td>
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        value={skuVal}
                        onChange={(e) => setSkuEdits((prev) => ({
                          ...prev,
                          [menu.id]: { sku: e.target.value, price: priceVal },
                        }))}
                        placeholder="Kode SKU aplikasi..."
                        className="ui-input w-40 px-2 py-1 font-mono text-[11px] font-bold"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        value={priceVal}
                        onChange={(e) => setSkuEdits((prev) => ({
                          ...prev,
                          [menu.id]: { sku: skuVal, price: e.target.value },
                        }))}
                        className="ui-input w-28 px-2 py-1 font-mono text-[11px] font-bold"
                      />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        disabled={busyAction === `MAP:${menu.id}`}
                        onClick={() => void handleSaveSingleMapping(menu)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-emerald-400 hover:text-emerald-700 cursor-pointer"
                      >
                        {mapped ? 'Update' : 'Simpan'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Webhook Logs */}
      {(overview?.recentEvents?.length || 0) > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500">
            Log Event Webhook &amp; Simulasi Terbaru
          </h3>
          <div className="mt-2 divide-y divide-slate-100 text-xs">
            {overview!.recentEvents.slice(0, 6).map((evt) => (
              <div key={evt.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-black text-slate-800">
                    {evt.platform}
                  </span>
                  <span className="font-bold text-slate-800">{evt.eventType}</span>
                  <span className="font-mono text-[11px] text-slate-500">{evt.externalOrderId}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                    evt.processingStatus === 'PROCESSED' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                  }`}>
                    {evt.processingStatus}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {new Date(evt.receivedAt).toLocaleTimeString('id-ID')}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
