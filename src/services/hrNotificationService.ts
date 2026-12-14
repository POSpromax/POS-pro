import { getSupabase } from '../lib/supabase';

export type HrNotificationKind =
  | 'LEAVE_REQUEST'
  | 'KASBON_REQUEST'
  | 'SWAP_REQUEST'
  | 'LEAVE_REVIEWED'
  | 'KASBON_REVIEWED'
  | 'SWAP_REVIEWED';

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

type NativeNotify = { show: (options: { id: string; title: string; body: string }) => Promise<unknown> };

/**
 * Tampilkan notifikasi sistem: plugin native di APK, Notification API di
 * browser/PWA. Diam-diam gagal bila izin tidak ada (bunyi & kartu in-app tetap muncul).
 */
export async function showSystemNotification(item: Pick<HrNotification, 'id' | 'title' | 'body'>) {
  const native = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor?.Plugins?.PosNotify as NativeNotify | undefined;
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
