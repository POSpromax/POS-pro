/**
 * Pembatas laju untuk login PIN.
 *
 * Mengapa perlu: lockout di `verify_staff_pin` dikunci pada
 * `(branch_id, device_fingerprint_hash)`, sedangkan `device_fingerprint_hash`
 * dikirim oleh klien dan hanya divalidasi sebagai 64 karakter heksadesimal.
 * Penyerang yang mengacak hash tiap percobaan selalu mendapat penghitung baru,
 * sehingga batas 5 percobaan tidak pernah tercapai. PIN hanya 6 digit dan
 * dicocokkan ke SELURUH staf cabang, jadi ruang pencarian efektifnya kecil.
 *
 * Desain yang dipilih:
 *  - Hanya percobaan GAGAL yang dihitung, dan login berhasil mereset penghitung.
 *    Seluruh tablet satu outlet berbagi satu IP publik (NAT), jadi menghitung
 *    semua permintaan berisiko mengunci outlet dan menghentikan penjualan.
 *  - Kunci per (IP, branchId), bukan per IP saja, agar satu cabang bermasalah
 *    tidak memengaruhi cabang lain di belakang jaringan yang sama.
 *  - Disimpan di memori proses: hilang saat deploy. Itu diterima — tujuannya
 *    memperlambat penebakan dari ribuan per menit menjadi belasan, bukan
 *    menjadi catatan audit (audit_events sudah merekam AUTH_PIN_FAILED).
 */

import { normalizeBranchId } from '../utils/branchId';

const WINDOW_MS = 60_000;
const MAX_FAILURES = 10;
const BLOCK_MS = 5 * 60_000;
const PRUNE_EVERY_MS = 10 * 60_000;

type Entry = { failures: number[]; blockedUntil: number };

const buckets = new Map<string, Entry>();
let lastPrune = Date.now();

const prune = (now: number): void => {
  if (now - lastPrune < PRUNE_EVERY_MS) return;
  lastPrune = now;
  for (const [key, e] of buckets) {
    const live = e.failures.some((t) => now - t < WINDOW_MS);
    if (!live && e.blockedUntil < now) buckets.delete(key);
  }
};

const keyOf = (ip: string, branchId: unknown): string =>
  // Ejaan ID yang berbeda untuk cabang yang sama harus berbagi satu penghitung.
  `${ip}|${typeof branchId === 'string' ? normalizeBranchId(branchId).toLowerCase().slice(0, 64) : '-'}`;

/** Sisa detik blokir, atau 0 bila boleh mencoba. */
export function pinAttemptBlockedFor(ip: string, branchId: unknown): number {
  const now = Date.now();
  prune(now);
  const e = buckets.get(keyOf(ip, branchId));
  if (!e || e.blockedUntil <= now) return 0;
  return Math.ceil((e.blockedUntil - now) / 1000);
}

/** Catat satu percobaan gagal; memblokir bila melewati ambang. */
export function recordPinFailure(ip: string, branchId: unknown): void {
  const now = Date.now();
  const key = keyOf(ip, branchId);
  const e = buckets.get(key) || { failures: [], blockedUntil: 0 };
  e.failures = e.failures.filter((t) => now - t < WINDOW_MS);
  e.failures.push(now);
  if (e.failures.length >= MAX_FAILURES) {
    e.blockedUntil = now + BLOCK_MS;
    e.failures = [];
  }
  buckets.set(key, e);
}

/** Login berhasil: bersihkan penghitung supaya kasir sah tidak pernah terblokir. */
export function clearPinFailures(ip: string, branchId: unknown): void {
  buckets.delete(keyOf(ip, branchId));
}
