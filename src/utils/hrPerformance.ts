/**
 * Katalog penalti operasional, perhitungan skor budaya kerja & KPI karyawan,
 * serta penentuan Grade Disiplin (A / B / C / D).
 */

export type DisciplineGrade = 'A' | 'B' | 'C' | 'D';

export interface PenaltyCatalogItem {
  code: string;
  label: string;
  defaultAmount: number;
  points: number;
}

export const DEFAULT_PENALTY_CATALOG: PenaltyCatalogItem[] = [
  { code: 'TIDAK_PAKAI_SERAGAM', label: 'Tidak Pakai Seragam', defaultAmount: 25_000, points: 8 },
  { code: 'TIDAK_BAWA_ATRIBUT', label: 'Tidak Pakai Apron / Atribut', defaultAmount: 15_000, points: 5 },
  { code: 'AREA_KOTOR', label: 'Area Kerja Kotor / Tidak Rapih', defaultAmount: 20_000, points: 6 },
  { code: 'HP_SAAT_KERJA', label: 'Main HP saat Jam Kerja', defaultAmount: 25_000, points: 8 },
  { code: 'PELANGGARAN_SOP', label: 'Pelanggaran SOP Operasional', defaultAmount: 50_000, points: 12 },
  { code: 'LAINNYA', label: 'Penalti Lainnya', defaultAmount: 0, points: 5 },
];

export const normalizePenaltyCatalog = (raw: unknown): PenaltyCatalogItem[] => {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_PENALTY_CATALOG;
  const cleaned = raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const code = String(obj.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      const label = String(obj.label || '').trim();
      if (!code || !label) return null;
      return {
        code,
        label,
        defaultAmount: Math.max(0, Math.round(Number(obj.defaultAmount) || 0)),
        points: Math.max(0, Math.min(50, Math.round(Number(obj.points) || 5))),
      };
    })
    .filter((entry): entry is PenaltyCatalogItem => Boolean(entry));
  return cleaned.length ? cleaned : DEFAULT_PENALTY_CATALOG;
};

export interface PerformanceScoreInput {
  /** Skor kehadiran / disiplin absensi (0-100). Bobot 35%. */
  attendanceScore: number;
  /** Skor kebersihan area & peralatan (0-100). Bobot 20%. */
  cleanlinessScore: number;
  /** Skor kerapihan seragam & penampilan (0-100). Bobot 15%. */
  neatnessScore: number;
  /** Skor hospitality / keramahan & pelayanan (0-100). Bobot 20%. */
  hospitalityScore: number;
  /** Skor kepatuhan SOP & kerja tim (0-100). Bobot 10%. */
  sopScore: number;
  /** Total poin pengurang dari penalti aktif periode tersebut. */
  penaltyPoints?: number;
}

export interface PerformanceScoreResult {
  totalScore: number;
  grade: DisciplineGrade;
  label: string;
  tone: 'good' | 'info' | 'warn' | 'bad';
  summary: string;
}

const clampScore = (v: unknown, fallback = 80): number => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, n));
};

export function computePerformanceGrade(input: PerformanceScoreInput): PerformanceScoreResult {
  const attendance = clampScore(input.attendanceScore, 100);
  const cleanliness = clampScore(input.cleanlinessScore, 80);
  const neatness = clampScore(input.neatnessScore, 80);
  const hospitality = clampScore(input.hospitalityScore, 80);
  const sop = clampScore(input.sopScore, 80);
  const penalty = Math.max(0, Math.min(60, Math.round(Number(input.penaltyPoints) || 0)));

  const weighted =
    attendance * 0.35 +
    cleanliness * 0.20 +
    neatness * 0.15 +
    hospitality * 0.20 +
    sop * 0.10;
  const totalScore = Math.max(0, Math.min(100, Math.round(weighted - penalty)));

  if (totalScore >= 88) {
    return {
      totalScore,
      grade: 'A',
      label: 'Grade A · Teladan',
      tone: 'good',
      summary: 'Disiplin dan budaya kerja sangat baik. Pertahankan konsistensi layanan.',
    };
  }
  if (totalScore >= 75) {
    return {
      totalScore,
      grade: 'B',
      label: 'Grade B · Baik',
      tone: 'info',
      summary: 'Kinerja stabil dan memenuhi standar outlet. Tingkatkan detail konsistensi.',
    };
  }
  if (totalScore >= 60) {
    return {
      totalScore,
      grade: 'C',
      label: 'Grade C · Perlu Pembinaan',
      tone: 'warn',
      summary: 'Beberapa aspek disiplin/budaya kerja perlu segera diperbaiki.',
    };
  }
  return {
    totalScore,
    grade: 'D',
    label: 'Grade D · Kritis',
    tone: 'bad',
    summary: 'Perlu evaluasi & pendampingan intensif oleh manajemen.',
  };
}

export function gradeBadgeStyle(grade: DisciplineGrade): string {
  switch (grade) {
    case 'A':
      return 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200';
    case 'B':
      return 'bg-sky-50 text-sky-700 ring-1 ring-sky-200';
    case 'C':
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200';
    case 'D':
    default:
      return 'bg-rose-50 text-rose-700 ring-1 ring-rose-200';
  }
}
