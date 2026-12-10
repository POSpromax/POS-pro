import type { Shift } from '../types/pos';

/** Penanda tutup shift darurat yang ditulis server ke catatan (variance_reason). */
export const SHIFT_SYSTEM_NOTE_MARKER = '[SISTEM]';

/** Shift terbuka lebih lama dari ini dianggap menggantung (lupa/gagal ditutup). */
export const SHIFT_STALE_HOURS = 16;

export interface ShiftIssue {
  level: 'warning' | 'danger';
  message: string;
}

const rupiah = (n: number) => `Rp ${Math.abs(Math.round(n)).toLocaleString('id-ID')}`;

/**
 * Daftar masalah sebuah shift untuk ditampilkan sebagai notice di halaman shift.
 * Murni dihitung dari data shift: tidak ada yang memblokir penutupan, semua
 * hanya ditandai supaya pemilik bisa mengaudit.
 */
export function getShiftIssues(shift: Shift, now: number = Date.now()): ShiftIssue[] {
  const issues: ShiftIssue[] = [];
  const startedAt = new Date(shift.startTime).getTime();

  if (shift.status === 'OPEN' && Number.isFinite(startedAt)) {
    const hours = (now - startedAt) / 3_600_000;
    if (hours >= SHIFT_STALE_HOURS) {
      const tgl = new Date(startedAt).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      issues.push({ level: 'danger', message: `Shift menggantung: dibuka ${tgl} (${Math.floor(hours)} jam) dan belum ditutup.` });
    }
  }

  if (shift.status === 'CLOSED') {
    if (shift.actualCash == null) {
      issues.push({ level: 'warning', message: 'Ditutup tanpa hitungan uang fisik — selisih kas tidak diketahui.' });
    }
    const variance = Number(shift.varianceAmount ?? 0);
    if (variance !== 0) {
      issues.push({
        level: Math.abs(variance) >= 50_000 ? 'danger' : 'warning',
        message: variance < 0 ? `Kas kurang ${rupiah(variance)} (selisih minus).` : `Kas lebih ${rupiah(variance)} (selisih plus).`,
      });
    }
    if (shift.expectedCash != null && shift.expectedCash < 0) {
      issues.push({ level: 'warning', message: `Kas diharapkan negatif (${'-' + rupiah(shift.expectedCash)}): pengeluaran melebihi modal + penjualan tunai.` });
    }
  }

  if (shift.notes?.includes(SHIFT_SYSTEM_NOTE_MARKER)) {
    issues.push({ level: 'danger', message: 'Ditutup dengan mode darurat sistem — periksa catatan shift.' });
  }

  return issues;
}
