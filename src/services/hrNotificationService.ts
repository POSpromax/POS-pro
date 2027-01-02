import { getSupabase } from '../lib/supabase';

export type HrNotificationKind =
  | 'LEAVE_REQUEST'
  | 'KASBON_REQUEST'
  | 'SWAP_REQUEST'
  | 'LEAVE_REVIEWED'
  | 'KASBON_REVIEWED'
  | 'SWAP_REVIEWED'
  | 'DISCIPLINE_WARNING'
  | 'PENALTY_NOTICE'
  | 'PERFORMANCE_REVIEW';

export interface HrNotification {
  id: string;
  branch_id: string | null;
  kind: HrNotificationKind;
  title: string;
  body: string;
  ref_table: string | null;
  ref_id: string | null;
  created_at: string;
  read_at: string | null;
}

async function request(method: 'GET' | 'PATCH', body?: Record<string, unknown>) {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sesi telah berakhir');
  const response = await fetch('/api/hr-notifications', {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Notifikasi gagal dimuat');
  return payload;
}

export const loadHrNotifications = (): Promise<{ items: HrNotification[]; unread: number; ready: boolean }> => request('GET');
export const markHrNotificationsRead = (ids: string[]) => request('PATCH', { ids });
export const markAllHrNotificationsRead = () => request('PATCH', { all: true });

/** Pengajuan yang menunggu tindakan (bukan sekadar kabar keputusan). */
export const isActionableKind = (kind: HrNotificationKind) => kind.endsWith('_REQUEST');

export interface NativeNotifyStatus { notificationsAllowed: boolean; batteryUnrestricted: boolean; inboxEnabled: boolean }

type NativeNotify = {
  show: (options: { id: string; title: string; body: string }) => Promise<unknown>;
  // Ada sejak APK 1.2 (penerima latar belakang). APK lama hanya punya show().
  deviceId?: () => Promise<{ deviceId: string }>;
  orderAlert?: (options: { id: string; title: string; body: string }) => Promise<{ rang: boolean; shown: boolean; alarmVolume: number }>;
  stopOrderAlert?: () => Promise<void>;
  enableInbox?: (options: { token: string; baseUrl: string }) => Promise<NativeNotifyStatus>;
  disableInbox?: () => Promise<NativeNotifyStatus>;
  status?: () => Promise<NativeNotifyStatus>;
  requestPermission?: () => Promise<NativeNotifyStatus>;
  openBatterySettings?: () => Promise<NativeNotifyStatus>;
  openNotificationSettings?: () => Promise<NativeNotifyStatus>;
};

export const getNativeNotify = (): NativeNotify | undefined =>
  (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor?.Plugins?.PosNotify as NativeNotify | undefined;

/** APK dengan penerima notifikasi latar belakang (1.2+). */
export const hasNativeInbox = () => Boolean(getNativeNotify()?.enableInbox);

let nativeInboxActive = false;
const INBOX_SESSION_KEY = 'pospro_native_inbox_user';

/**
 * Daftarkan HP ini sebagai penerima notifikasi latar belakang untuk akun yang
 * login (owner/manajer). Sekali per sesi aplikasi; token perangkat lama di HP
 * ini dicabut server. Gagal diam-diam: lonceng in-app tetap jalan.
 */
export async function enableNativeInbox(userId: string): Promise<NativeNotifyStatus | null> {
  const native = getNativeNotify();
  if (!native?.enableInbox || !native.deviceId || !native.status) return null;
  if (!window.location.origin.startsWith('https://')) return null;
  try {
    const current = await native.status();
    if (current.inboxEnabled && sessionStorage.getItem(INBOX_SESSION_KEY) === userId) {
      nativeInboxActive = true;
      return current;
    }
    const { deviceId } = await native.deviceId();
    const { data } = await getSupabase().auth.getSession();
    const token = data.session?.access_token;
    if (!token) return null;
    const response = await fetch('/api/hr-notifications/device', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || typeof payload.token !== 'string') return current;
    const status = await native.enableInbox({ token: payload.token, baseUrl: window.location.origin });
    sessionStorage.setItem(INBOX_SESSION_KEY, userId);
    nativeInboxActive = status.inboxEnabled;
    return status;
  } catch {
    return null;
  }
}

/** Cabut penerima latar belakang (logout / ganti akun di HP bersama). */
export async function disableNativeInbox(): Promise<void> {
  nativeInboxActive = false;
  try { sessionStorage.removeItem(INBOX_SESSION_KEY); } catch { /* ignore */ }
  try { await getNativeNotify()?.disableInbox?.(); } catch { /* APK lama */ }
}

/**
 * Tampilkan notifikasi sistem: plugin native di APK, Notification API di
 * browser/PWA. Diam-diam gagal bila izin tidak ada (bunyi & kartu in-app tetap muncul).
 */
export async function showSystemNotification(item: Pick<HrNotification, 'id' | 'title' | 'body'>) {
  const native = getNativeNotify();
  // Penerima latar belakang sudah memunculkan notifikasi yang sama (ID sama,
  // tanpa bunyi ganda); jangan kirim dari WebView juga.
  if (nativeInboxActive) return true;
  if (native?.show) {
    try { await native.show({ id: item.id, title: item.title, body: item.body }); return true; } catch { return false; }
  }
  if (typeof Notification === 'undefined') return false;
  try {
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission !== 'granted') return false;
    const registration = await navigator.serviceWorker?.getRegistration?.();
    if (registration?.showNotification) {
      await registration.showNotification(item.title, { body: item.body, tag: item.id, icon: '/pwa-192x192.png' });
    } else {
      new Notification(item.title, { body: item.body, tag: item.id });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Alarm pesanan pelanggan yang nyaring lewat APK (1.4+): nada alarm native pada
 * stream ALARM + notifikasi sistem. Tidak butuh sentuhan dan tidak ikut volume
 * media. Di browser biasa mengembalikan false (cukup bunyi web).
 */
export const ringNativeOrderAlert = (id: string, title: string, body: string): boolean => {
  const native = getNativeNotify();
  if (!native?.orderAlert) return false;
  native.orderAlert({ id, title, body }).catch(() => undefined);
  return true;
};

export const stopNativeOrderAlert = () => { getNativeNotify()?.stopOrderAlert?.().catch(() => undefined); };
