/**
 * Jadwal otomatis dari Pengaturan Karyawan (staff_schedules mingguan):
 * workDays (0=Minggu..6=Sabtu) + shiftStart/shiftEnd.
 *
 * Dipakai editor Jadwal Shift agar sel kosong terisi otomatis dan tetap
 * sinkron saat pengaturan karyawan berubah. Assignment per tanggal
 * (staff_shift_assignments) selalu menang bila ada.
 */

export interface WeeklyShiftSource {
  workDays?: number[] | null;
  shiftStart?: string | null;
  shiftEnd?: string | null;
}

export interface AutoShiftPlan {
  startsAt: string;
  endsAt: string;
  label: string;
  status: 'SCHEDULED' | 'OFF';
}

const normalizeTime = (value?: string | null) => {
  const text = String(value || '').trim();
  if (!text) return '';
  const [hours, minutes] = text.split(':');
  return `${String(hours || '').padStart(2, '0')}:${String(minutes || '00').padStart(2, '0')}`.slice(0, 5);
};

/** Label shift diturunkan dari jam mulai (sama dengan matriks absensi). */
export const shiftLabelFromStart = (startsAt: string): string => {
  const raw = String(startsAt || '').trim();
  if (!raw) return 'SHIFT';
  const hour = Number(raw.split(':')[0]);
  if (!Number.isFinite(hour)) return 'SHIFT';
  if (hour < 11) return 'PAGI';
  if (hour < 15) return 'SIANG';
  if (hour < 18) return 'SORE';
  return 'MALAM';
};

/**
 * Rencana otomatis untuk satu staf pada tanggal ISO (YYYY-MM-DD).
 * - null  → pengaturan karyawan tidak lengkap (biarkan sel manual/+).
 * - OFF   → hari libur rutin menurut workDays.
 */
export const buildAutoShiftPlan = (staff: WeeklyShiftSource | null | undefined, dateIso: string): AutoShiftPlan | null => {
  const startsAt = normalizeTime(staff?.shiftStart);
  const endsAt = normalizeTime(staff?.shiftEnd);
  const workDays = Array.from(new Set(
    (Array.isArray(staff?.workDays) ? staff!.workDays! : [])
      .map((day) => Number(day))
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
  ));
  if (!startsAt || !endsAt || workDays.length === 0) return null;
  const date = new Date(`${dateIso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const weekday = date.getDay(); // 0 = Minggu
  if (!workDays.includes(weekday)) {
    return { startsAt: '00:00', endsAt: '00:00', label: 'LIBUR', status: 'OFF' };
  }
  return { startsAt, endsAt, label: shiftLabelFromStart(startsAt), status: 'SCHEDULED' };
};
