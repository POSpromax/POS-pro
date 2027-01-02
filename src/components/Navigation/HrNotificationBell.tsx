import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Award, BatteryWarning, Bell, BellOff, CalendarClock, CheckCheck, ChevronRight, HandCoins, Repeat2, ShieldAlert, ShieldCheck, Smartphone, X } from 'lucide-react';
import { ensureRealtimeAuth, getSupabase } from '../../lib/supabase';
import {
  type HrNotification,
  type HrNotificationKind,
  enableNativeInbox,
  getNativeNotify,
  hasNativeInbox,
  isActionableKind,
  loadHrNotifications,
  type NativeNotifyStatus,
  markAllHrNotificationsRead,
  markHrNotificationsRead,
  showSystemNotification,
} from '../../services/hrNotificationService';
import { playSelfOrderAlertSound, speakAnnouncement } from '../../utils/audioNotification';

interface Props {
  userId: string;
  enabled: boolean;
  /** Owner/manajer: penerima pengajuan, didaftarkan ke penerima latar belakang APK. */
  receivesRequests?: boolean;
  /** Buka layar terkait (tab absensi/HR) untuk notifikasi yang diketuk. */
  onOpen: (target: 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE') => void;
  tone?: 'light' | 'dark';
}

type HrBellTarget = 'LEAVE' | 'PAYROLL' | 'SCHEDULE' | 'DISCIPLINE';

const KIND_META: Record<HrNotificationKind, { icon: React.ReactNode; tint: string; target: HrBellTarget }> = {
  LEAVE_REQUEST: { icon: <CalendarClock className="h-4 w-4" />, tint: 'bg-sky-50 text-sky-600', target: 'LEAVE' },
  LEAVE_REVIEWED: { icon: <CalendarClock className="h-4 w-4" />, tint: 'bg-sky-50 text-sky-600', target: 'LEAVE' },
  KASBON_REQUEST: { icon: <HandCoins className="h-4 w-4" />, tint: 'bg-amber-50 text-amber-600', target: 'PAYROLL' },
  KASBON_REVIEWED: { icon: <HandCoins className="h-4 w-4" />, tint: 'bg-amber-50 text-amber-600', target: 'LEAVE' },
  SWAP_REQUEST: { icon: <Repeat2 className="h-4 w-4" />, tint: 'bg-violet-50 text-violet-600', target: 'SCHEDULE' },
  SWAP_REVIEWED: { icon: <Repeat2 className="h-4 w-4" />, tint: 'bg-violet-50 text-violet-600', target: 'SCHEDULE' },
  DISCIPLINE_WARNING: { icon: <ShieldAlert className="h-4 w-4" />, tint: 'bg-rose-50 text-rose-600', target: 'DISCIPLINE' },
  PENALTY_NOTICE: { icon: <ShieldAlert className="h-4 w-4" />, tint: 'bg-amber-50 text-amber-700', target: 'DISCIPLINE' },
  PERFORMANCE_REVIEW: { icon: <Award className="h-4 w-4" />, tint: 'bg-emerald-50 text-emerald-700', target: 'DISCIPLINE' },
};

const timeAgo = (iso: string) => {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'baru saja';
  if (diff < 3600) return `${Math.floor(diff / 60)} mnt lalu`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
  return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
};

const POLL_MS = 60_000;

/**
 * Lonceng notifikasi HR di header.
 * - Realtime INSERT (postgres_changes, RLS baris milik sendiri) → bunyi, suara,
 *   kartu melayang, dan notifikasi sistem (plugin APK / Notification API).
 * - Polling 60 dtk saat layar aktif + saat aplikasi kembali dibuka, sebagai
 *   cadangan bila websocket terputus.
 */
const isNativeApp = () => Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());

export const HrNotificationBell: React.FC<Props> = ({ userId, enabled, receivesRequests = false, onOpen, tone = 'light' }) => {
  const [items, setItems] = useState<HrNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [flash, setFlash] = useState<HrNotification | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const flashTimer = useRef<number | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<NativeNotifyStatus | null>(null);
  const nativeApp = isNativeApp();
  const showDeviceCard = nativeApp && receivesRequests;

  const readDeviceStatus = useCallback(async () => {
    try { setDeviceStatus((await getNativeNotify()?.status?.()) || null); } catch { /* APK lama */ }
  }, []);

  // HP owner/manajer: daftarkan penerima latar belakang (APK 1.2+).
  useEffect(() => {
    if (!enabled || !receivesRequests || !hasNativeInbox()) return undefined;
    let cancelled = false;
    void enableNativeInbox(userId).then((status) => { if (!cancelled && status) setDeviceStatus(status); });
    const onVisible = () => { if (document.visibilityState === 'visible') void readDeviceStatus(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
  }, [enabled, receivesRequests, userId, readDeviceStatus]);

  const announce = useCallback((item: HrNotification) => {
    if (seenRef.current.has(item.id)) return;
    seenRef.current.add(item.id);
    if (!primedRef.current) return;
    if (item.read_at) return;
    setFlash(item);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 7000);
    try { playSelfOrderAlertSound('Customer Order', false); } catch { /* audio terkunci */ }
    if (isActionableKind(item.kind)) window.setTimeout(() => speakAnnouncement(`Pengajuan baru. ${item.title}.`, 1), 1500);
    void showSystemNotification(item);
    window.dispatchEvent(new Event('hr:refresh'));
  }, []);

  const refresh = useCallback(async () => {
    try {
      const result = await loadHrNotifications();
      setItems(result.items);
      setUnread(result.unread);
      result.items.forEach(announce);
      primedRef.current = true;
    } catch { /* offline: coba lagi di siklus berikutnya */ }
  }, [announce]);

  useEffect(() => {
    if (!enabled) return undefined;
    seenRef.current = new Set();
    primedRef.current = false;
    void refresh();

    let channel: ReturnType<ReturnType<typeof getSupabase>['channel']> | null = null;
    let cancelled = false;
    void (async () => {
      try {
        await ensureRealtimeAuth();
        if (cancelled) return;
        channel = getSupabase()
          .channel(`hr-notify-${userId}`)
          .on('postgres_changes', {
            event: 'INSERT',
            schema: 'public',
            table: 'hr_notifications',
            filter: `recipient_user_id=eq.${userId}`,
          }, (payload) => {
            const row = payload.new as HrNotification;
            setItems((current) => [row, ...current.filter((item) => item.id !== row.id)].slice(0, 60));
            setUnread((count) => count + 1);
            announce(row);
          })
          .subscribe();
      } catch { /* realtime tidak tersedia: polling tetap berjalan */ }
    })();

    const poll = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      if (channel) void getSupabase().removeChannel(channel);
    };
  }, [enabled, userId, refresh, announce]);

  const handleOpenItem = async (item: HrNotification) => {
    setOpen(false);
    setFlash(null);
    if (!item.read_at) {
      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, read_at: new Date().toISOString() } : row)));
      setUnread((count) => Math.max(0, count - 1));
      void markHrNotificationsRead([item.id]).catch(() => undefined);
    }
    onOpen(KIND_META[item.kind]?.target || 'LEAVE');
  };

  const handleReadAll = async () => {
    setItems((current) => current.map((row) => ({ ...row, read_at: row.read_at || new Date().toISOString() })));
    setUnread(0);
    await markAllHrNotificationsRead().catch(() => undefined);
  };

  const sections = useMemo(() => {
    const pending = items.filter((item) => !item.read_at && isActionableKind(item.kind));
    const rest = items.filter((item) => !pending.includes(item));
    return { pending, rest };
  }, [items]);

  if (!enabled) return null;

  const allowNotifications = async () => {
    const native = getNativeNotify();
    const status = await native?.requestPermission?.().catch(() => null);
    if (status && !status.notificationsAllowed) await native?.openNotificationSettings?.().catch(() => null);
    void readDeviceStatus();
  };

  const deviceCard = (() => {
    if (!showDeviceCard) return null;
    if (!hasNativeInbox()) {
      return { tone: 'bg-amber-50 text-amber-800', icon: <Smartphone className="h-4 w-4" />, text: 'Perbarui aplikasi POS-PRO agar notifikasi tetap masuk saat aplikasi ditutup.', action: null };
    }
    if (!deviceStatus) return null;
    if (!deviceStatus.notificationsAllowed) {
      return { tone: 'bg-rose-50 text-rose-800', icon: <BellOff className="h-4 w-4" />, text: 'Notifikasi HP mati. Pengajuan baru tidak akan berbunyi.', action: { label: 'Izinkan', run: allowNotifications } };
    }
    if (!deviceStatus.batteryUnrestricted) {
      return { tone: 'bg-amber-50 text-amber-800', icon: <BatteryWarning className="h-4 w-4" />, text: 'Penghemat baterai bisa menunda notifikasi.', action: { label: 'Atur baterai', run: async () => { await getNativeNotify()?.openBatterySettings?.().catch(() => null); } } };
    }
    if (!deviceStatus.inboxEnabled) return null;
    return { tone: 'bg-emerald-50 text-emerald-800', icon: <ShieldCheck className="h-4 w-4" />, text: 'Notifikasi HP aktif, juga saat aplikasi ditutup.', action: null };
  })();

  const renderItem = (item: HrNotification) => {
    const meta = KIND_META[item.kind];
    return (
      <button key={item.id} type="button" onClick={() => void handleOpenItem(item)}
        className="flex w-full items-start gap-3 rounded-2xl px-3 py-3 text-left transition hover:bg-slate-50 active:scale-[.99]">
        <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${meta?.tint || 'bg-slate-100 text-slate-600'}`}>{meta?.icon || <Bell className="h-4 w-4" />}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-2">
            <span className={`text-[13.5px] leading-snug ${item.read_at ? 'font-semibold text-slate-600' : 'font-bold text-slate-900'}`}>{item.title}</span>
            <span className="shrink-0 pt-0.5 text-[11px] font-medium text-slate-400">{timeAgo(item.created_at)}</span>
          </span>
          {item.body && <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-snug text-slate-500">{item.body}</span>}
        </span>
        {!item.read_at && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-[var(--primary,#047857)]" />}
      </button>
    );
  };

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); if (showDeviceCard) void readDeviceStatus(); }}
        aria-label={unread ? `${unread} notifikasi belum dibaca` : 'Notifikasi'}
        className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition active:scale-95 ${tone === 'dark' ? 'border-white/15 bg-white/10 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
      >
        <Bell className={`h-4 w-4 ${unread ? 'hr-bell-ring' : ''}`} />
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-white bg-rose-500 px-1 text-[10px] font-extrabold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {flash && !open && createPortal(
        <button type="button" onClick={() => void handleOpenItem(flash)}
          className="hr-flash fixed inset-x-0 mx-auto top-[max(.75rem,env(safe-area-inset-top))] z-[120] flex w-[min(92vw,420px)] items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-left shadow-[0_18px_40px_rgba(15,23,42,.22)]">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${KIND_META[flash.kind]?.tint || ''}`}>{KIND_META[flash.kind]?.icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-bold uppercase tracking-wide text-slate-400">{isActionableKind(flash.kind) ? 'Perlu ditinjau' : 'Kabar pengajuan'}</span>
            <span className="block truncate text-[14px] font-bold text-slate-900">{flash.title}</span>
            {flash.body && <span className="block truncate text-[12.5px] text-slate-500">{flash.body}</span>}
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
        </button>,
        document.body,
      )}

      {open && createPortal(
        <div className="fixed inset-0 z-[130] flex items-end justify-center sm:items-start sm:justify-end sm:p-4">
          <button type="button" aria-label="Tutup" onClick={() => setOpen(false)} className="hr-scrim absolute inset-0 bg-slate-950/40 backdrop-blur-[2px]" />
          <section role="dialog" aria-label="Notifikasi" className="hr-sheet relative flex max-h-[calc(100%-3rem)] w-full flex-col overflow-hidden rounded-t-[1.5rem] bg-white shadow-2xl sm:mt-12 sm:max-h-[70vh] sm:w-[400px] sm:rounded-[1.5rem]">
            <span aria-hidden="true" className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-[16px] font-extrabold text-slate-900">Notifikasi</h2>
                <p className="text-[12px] font-medium text-slate-500">{unread ? `${unread} belum dibaca` : 'Semua sudah dibaca'}</p>
              </div>
              {unread > 0 && (
                <button type="button" onClick={() => void handleReadAll()} className="flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1.5 text-[12px] font-bold text-slate-700"><CheckCheck className="h-3.5 w-3.5" /> Tandai dibaca</button>
              )}
              <button type="button" onClick={() => setOpen(false)} aria-label="Tutup" className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-700"><X className="h-4 w-4" /></button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 pb-[max(.75rem,env(safe-area-inset-bottom))]">
              {deviceCard && (
                <div className={`mx-1 mb-2 flex items-center gap-2.5 rounded-2xl px-3 py-2.5 ${deviceCard.tone}`}>
                  <span className="shrink-0">{deviceCard.icon}</span>
                  <p className="min-w-0 flex-1 text-[12.5px] font-semibold leading-snug">{deviceCard.text}</p>
                  {deviceCard.action && (
                    <button type="button" onClick={() => void deviceCard.action?.run()} className="shrink-0 rounded-full bg-white px-3 py-1.5 text-[12px] font-bold shadow-sm">{deviceCard.action.label}</button>
                  )}
                </div>
              )}
              {items.length === 0 && (
                <div className="px-6 py-12 text-center">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"><ShieldCheck className="h-6 w-6" /></span>
                  <p className="mt-3 text-[14px] font-bold text-slate-800">Belum ada notifikasi</p>
                  <p className="mt-1 text-[12.5px] text-slate-500">Pengajuan izin, kasbon, dan tukar shift akan muncul di sini.</p>
                </div>
              )}
              {sections.pending.length > 0 && <p className="px-3 pb-1 pt-2 text-[11.5px] font-bold text-rose-600">Perlu ditinjau · {sections.pending.length}</p>}
              {sections.pending.map(renderItem)}
              {sections.rest.length > 0 && sections.pending.length > 0 && <p className="px-3 pb-1 pt-3 text-[11.5px] font-bold text-slate-400">Sebelumnya</p>}
              {sections.rest.map(renderItem)}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
