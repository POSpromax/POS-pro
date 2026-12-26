/**
 * Aturan umur sesi absensi (murni, tanpa akses database).
 *
 * Shift outlet 12–13 jam. Batas lama "sesi basi" tepat 12 jam membuat clock-out
 * NORMAL dianggap lupa absen: sesi ditutup otomatis lalu dibuat ulang sebagai
 * sesi ganda. Data Desember 2026: clock-out normal selalu < 13 jam, sedangkan
 * clock-in hari berikutnya selalu > 20 jam sejak clock-in terakhir. 18 jam
 * memisahkan keduanya dengan ruang untuk lembur.
 */
const HOUR_MS = 60 * 60 * 1000;
/** Lewat dari ini sesi terbuka pasti lupa clock-out dan tidak bisa ditutup manual. */
export const SESSION_STALE_MS = 18 * HOUR_MS;
/** Lewat dari ini dan sudah ganti hari: karyawan boleh memilih mulai shift baru. */
export const SESSION_OVERDUE_MS = 14 * HOUR_MS;

export type OpenSessionState = 'ACTIVE' | 'OVERDUE' | 'STALE';

export const localDateKey = (value: Date | string | number, timeZone: string) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(value));

export function classifyOpenSession(clockInAt: string, timeZone: string, nowMs = Date.now()): OpenSessionState {
  const ageMs = nowMs - new Date(clockInAt).getTime();
  if (ageMs > SESSION_STALE_MS) return 'STALE';
  if (ageMs > SESSION_OVERDUE_MS && localDateKey(clockInAt, timeZone) !== localDateKey(nowMs, timeZone)) return 'OVERDUE';
  return 'ACTIVE';
}

/** Menit-dalam-hari (0..1439) pada zona waktu outlet. */
export const localMinuteOfDay = (iso: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(map.hour) * 60 + Number(map.minute);
};

/** Satu rumus telat untuk penyimpanan, riwayat, dan (lewat aturan yang sama) payroll. */
export function computeMinutesLate(
  occurredAt: string,
  timeZone: string,
  schedule: { starts_at?: string | null; grace_minutes?: number | null; spans_midnight?: boolean | null } | null | undefined,
  policyGraceMinutes: number,
): number {
  if (!schedule?.starts_at) return 0;
  const [hours, minutes] = String(schedule.starts_at).split(':').map(Number);
  let delta = localMinuteOfDay(occurredAt, timeZone) - (hours * 60 + minutes);
  if (schedule.spans_midnight && delta < -720) delta += 1440;
  return Math.max(0, delta - Math.max(policyGraceMinutes || 0, Number(schedule.grace_minutes || 0)));
}

/** Tabel/kolom belum ada (migrasi belum jalan) — BUKAN gangguan sesaat database. */
export const isMissingSchema = (error: { code?: string } | null | undefined) => (
  ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(String(error?.code || ''))
);
