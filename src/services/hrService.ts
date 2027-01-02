import { getSupabase } from '../lib/supabase';
import type { DisciplineRules } from '../utils/hrDiscipline';
import type { DisciplineGrade, PenaltyCatalogItem } from '../utils/hrPerformance';

// ── Existing types ────────────────────────────────────────────────────────────

export interface LeaveRequest {
  id: string;
  user_id: string;
  staffName: string;
  leave_type: 'SICK' | 'PERMIT' | 'ANNUAL' | 'UNPAID';
  start_date: string;
  end_date: string;
  reason: string;
  attachment_url?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  review_note?: string;
  created_at: string;
  /** Cabang asal pengajuan (daftar izin digabung lintas cabang). */
  branchName?: string | null;
}

export interface PayrollProfile {
  user_id: string;
  staffName: string;
  branch_id?: string;
  branchName?: string | null;
  // Gaji flat bulanan — nominal tetap per bulan, tidak bergantung jumlah hari
  base_salary: number;
  meal_allowance: number;
  transport_allowance: number;
  overtime_hourly_rate: number;
  late_deduction_per_minute: number;
}

export interface HrLeaveReason {
  code: 'SICK' | 'PERMIT' | 'ANNUAL' | 'UNPAID';
  label: string;
  enabled: boolean;
  paid: boolean;
}

export interface LatePenaltyTier {
  maxMinutes: number;
  amount: number;
}

export interface HrConfig {
  leaveReasons: HrLeaveReason[];
  latePenaltyGraceMinutes: number;
  latePenaltyTiers?: LatePenaltyTier[];
  overtimeMinMinutes?: number;
  workingDays: number[];
  disciplineRules?: DisciplineRules;
  penaltyCatalog?: PenaltyCatalogItem[];
}

export interface HrPenaltyRecord {
  id: string;
  tenant_id?: string;
  branch_id?: string | null;
  user_id: string;
  staffName?: string;
  period: string;
  occurred_date: string;
  category: string;
  label: string;
  amount: number;
  points: number;
  notes?: string;
  status: 'ACTIVE' | 'WAIVED';
  created_at?: string;
}

export interface HrPerformanceReviewRecord {
  id: string;
  tenant_id?: string;
  branch_id?: string | null;
  user_id: string;
  staffName?: string;
  period: string;
  cleanliness_score: number;
  neatness_score: number;
  hospitality_score: number;
  sop_score: number;
  attendance_score: number;
  penalty_points: number;
  total_score: number;
  discipline_grade: DisciplineGrade;
  notes?: string;
  notified_at?: string | null;
  updated_at?: string;
}

export interface DisciplineWarning {
  id: string;
  tenant_id?: string;
  user_id: string;
  staffName?: string;
  period: string;
  level: number;
  code: string;
  title: string;
  message: string;
  consequence?: string;
  metrics?: Record<string, unknown>;
  status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED' | 'REVOKED';
  recommended_action?: 'NONE' | 'REVOKE_ACCESS' | 'TERMINATE';
  issued_by?: string | null;
  issued_at: string;
  acknowledged_at?: string | null;
  resolved_at?: string | null;
  resolution_note?: string | null;
  created_at?: string;
}

export interface PayrollAdjustment {
  user_id: string;
  period: string;
  bonus: number;
  note: string;
}

// ── Kasbon (pinjaman gaji di muka) ───────────────────────────────────────────

export type KasbonStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID';

export interface KasbonRecord {
  id: string;
  user_id: string;
  staffName: string;
  branch_id: string;
  branchName?: string | null;
  amount: number;                  // Nominal kasbon
  reason: string;                  // Keterangan pengajuan
  status: KasbonStatus;
  requested_at: string;            // ISO datetime
  reviewed_by?: string;            // user_id reviewer
  reviewed_at?: string;
  review_note?: string;
  deduct_month?: string;           // Format "YYYY-MM" — bulan potongan (default: bulan berikutnya)
  deducted_at?: string;            // Saat sudah dipotong dari slip gaji
}

// ── Slip gaji yang sudah dikalkulasi ─────────────────────────────────────────

export interface PayslipData {
  staffId: string;
  staffName: string;
  phone?: string;
  period: string;               // Format "YYYY-MM"
  periodLabel: string;          // Format "Januari 2025"
  baseSalary: number;
  mealAllowance: number;
  transportAllowance: number;
  overtimeMinutes: number;
  overtimePay: number;
  grossSalary: number;          // base + meal + transport + overtime
  bonus: number;                // Bonus manual per periode (reward)
  lateDeduction: number;        // Potongan keterlambatan (dari attendance)
  kasbonDeduction: number;      // Kasbon yang dipotong bulan ini
  totalDeduction: number;       // lateDeduction + kasbonDeduction
  netSalary: number;            // grossSalary - totalDeduction
  lateMinutes: number;          // Total menit terlambat dalam periode
  attendanceCount: number;      // Jumlah hari hadir
  notes?: string;
}


export type PayrollPeriodStatus = 'DRAFT' | 'FINALIZED' | 'PAID' | 'LOCKED';

export interface PayrollPeriodRecord {
  id: string;
  branch_id: string;
  period: string;
  status: PayrollPeriodStatus;
  finalized_at?: string;
  paid_at?: string;
  locked_at?: string;
  updated_at?: string;
}

export interface PayrollSnapshotRecord {
  id: string;
  branch_id: string;
  payroll_period_id: string;
  period: string;
  user_id: string;
  staff_name: string;
  base_salary: number;
  meal_allowance: number;
  transport_allowance: number;
  overtime_minutes: number;
  overtime_pay: number;
  gross_salary: number;
  attendance_count: number;
  late_minutes: number;
  late_deduction: number;
  kasbon_deduction: number;
  manual_adjustment: number;
  total_deduction: number;
  net_salary: number;
  calculation_meta?: Record<string, unknown>;
}

export interface HrData {
  consolidated?: boolean;
  payrollProfileConflicts?: Array<{ userId: string; staffName: string; branches: string[] }>;
  canManage: boolean;
  leaveRequests: LeaveRequest[];
  payrollProfiles: PayrollProfile[];
  kasbonRecords?: KasbonRecord[];
  hrConfig?: HrConfig;
  payrollPeriods?: PayrollPeriodRecord[];
  payrollSnapshots?: PayrollSnapshotRecord[];
  payrollAdjustments?: PayrollAdjustment[];
  disciplineWarnings?: DisciplineWarning[];
  /** false bila migration 078 belum diterapkan di database. */
  disciplineTableReady?: boolean;
  penalties?: HrPenaltyRecord[];
  penaltiesTableReady?: boolean;
  performanceReviews?: HrPerformanceReviewRecord[];
  performanceTableReady?: boolean;
  /** Periode YYYY-MM yang gajinya sudah diposting ke Jurnal Keuangan. */
  postedPayrollPeriods?: string[];
}

// ── HTTP helper ───────────────────────────────────────────────────────────────

async function requestHr(method: string, body: Record<string, unknown>): Promise<any> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sesi telah berakhir');
  const query = method === 'GET' ? `?${new URLSearchParams(body as Record<string, string>).toString()}` : '';
  const response = await fetch(`/api/hr${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Operasi HR gagal');
  return payload;
}

// ── Existing endpoints ────────────────────────────────────────────────────────

export const loadHrData = (branchId: string, period?: string, scope?: 'ALL'): Promise<HrData> =>
  requestHr('GET', { branchId, ...(period ? { period } : {}), ...(scope ? { scope } : {}) });

export const submitLeave = (payload: Record<string, unknown>) =>
  requestHr('POST', { action: 'SUBMIT_LEAVE', ...payload });

export const reviewLeave = (payload: Record<string, unknown>) =>
  requestHr('PATCH', { action: 'REVIEW_LEAVE', ...payload });

export const savePayrollProfile = (payload: Record<string, unknown>) =>
  requestHr('PATCH', { action: 'SAVE_PAYROLL_PROFILE', ...payload });

export const saveHrConfig = (payload: Record<string, unknown>) =>
  requestHr('PATCH', { action: 'SAVE_HR_CONFIG', ...payload });

export const savePayrollAdjustment = (payload: { branchId: string; userId: string; period: string; bonus: number; note?: string }) =>
  requestHr('PATCH', { action: 'SAVE_PAYROLL_ADJUSTMENT', ...payload });

// ── Disiplin & evaluasi karyawan (migration 078) ──────────────────────────────

export const issueDisciplineWarning = (payload: {
  branchId: string;
  userId: string;
  period: string;
  level: number;
  code?: string;
  title: string;
  message: string;
  consequence?: string;
  metrics?: Record<string, unknown>;
  recommendedAction?: 'NONE' | 'REVOKE_ACCESS' | 'TERMINATE';
  notifyEmployee?: boolean;
}) => requestHr('PATCH', { action: 'ISSUE_DISCIPLINE_WARNING', ...payload });

export const acknowledgeDisciplineWarning = (payload: { branchId: string; warningId: string }) =>
  requestHr('PATCH', { action: 'ACKNOWLEDGE_DISCIPLINE_WARNING', ...payload });

export const updateDisciplineWarning = (payload: {
  branchId: string;
  warningId: string;
  warningStatus?: 'ACTIVE' | 'RESOLVED' | 'REVOKED';
  applyAction?: 'NONE' | 'REVOKE_ACCESS' | 'TERMINATE';
  resolutionNote?: string;
}) => requestHr('PATCH', { action: 'UPDATE_DISCIPLINE_WARNING', ...payload });

// ── Kasbon endpoints ──────────────────────────────────────────────────────────

export const requestKasbon = (payload: {
  branchId: string;
  userId?: string;
  amount: number;
  reason: string;
  deductMonth?: string;
}) => requestHr('POST', { action: 'REQUEST_KASBON', ...payload });

export const reviewKasbon = (payload: {
  branchId: string;
  kasbonId: string;
  status: 'APPROVED' | 'REJECTED';
  reviewNote?: string;
}) => requestHr('PATCH', { action: 'REVIEW_KASBON', ...payload });

export const deductKasbon = (payload: {
  branchId: string;
  kasbonId: string;
}) => requestHr('PATCH', { action: 'DEDUCT_KASBON', ...payload });


export const finalizePayrollPeriod = (payload: { branchId: string; period: string }) =>
  requestHr('PATCH', { action: 'FINALIZE_PAYROLL_PERIOD', ...payload });

export const markPayrollPaid = (payload: { branchId: string; period: string }) =>
  requestHr('PATCH', { action: 'MARK_PAYROLL_PAID', ...payload });

export const lockPayrollPeriod = (payload: { branchId: string; period: string }) =>
  requestHr('PATCH', { action: 'LOCK_PAYROLL_PERIOD', ...payload });

// ── Penalti custom (seragam, atribut, SOP) & Evaluasi KPI Budaya Kerja ────────

export const addHrPenalty = (payload: {
  branchId: string;
  userId: string;
  period: string;
  occurredDate?: string;
  category: string;
  label: string;
  amount: number;
  points?: number;
  notes?: string;
  notifyEmployee?: boolean;
}) => requestHr('POST', { action: 'ADD_PENALTY', ...payload });

export const updateHrPenaltyStatus = (payload: {
  branchId: string;
  penaltyId: string;
  penaltyStatus: 'ACTIVE' | 'WAIVED';
}) => requestHr('PATCH', { action: 'UPDATE_PENALTY_STATUS', ...payload });

export const saveHrPerformanceReview = (payload: {
  branchId: string;
  userId: string;
  period: string;
  attendanceScore: number;
  cleanlinessScore: number;
  neatnessScore: number;
  hospitalityScore: number;
  sopScore: number;
  notes?: string;
  notifyEmployee?: boolean;
}) => requestHr('PATCH', { action: 'SAVE_PERFORMANCE_REVIEW', ...payload });

// ── Payslip kalkulasi (local — tidak memerlukan API call) ─────────────────────

export function calculatePayslip(params: {
  profile: PayrollProfile;
  staffId: string;
  staffName: string;
  phone?: string;
  period: string;              // "YYYY-MM"
  lateMinutes: number;
  attendanceCount: number;
  kasbonDeduction: number;
  overtimeMinutes?: number;
  overtimePay?: number;
  bonus?: number;
  notes?: string;
}): PayslipData {
  const { profile, period, lateMinutes, kasbonDeduction } = params;

  // Format label periode (mis. "2025-01" → "Januari 2025")
  const [yr, mo] = period.split('-').map(Number);
  const periodLabel = new Date(yr, mo - 1, 1).toLocaleDateString('id-ID', {
    month: 'long',
    year: 'numeric',
  });

  const mealAllowance = profile.meal_allowance ?? 0;
  const transportAllowance = profile.transport_allowance ?? 0;
  const overtimeMinutes = Math.max(0, Math.round(params.overtimeMinutes ?? 0));
  const overtimePay = Math.max(0, Math.round(params.overtimePay ?? 0));
  const grossSalary = (profile.base_salary ?? 0) + mealAllowance + transportAllowance + overtimePay;
  const bonus = Math.max(0, Math.round(params.bonus ?? 0));
  const lateDeduction = Math.round(lateMinutes * (profile.late_deduction_per_minute ?? 0));
  const totalDeduction = lateDeduction + (kasbonDeduction ?? 0);
  const netSalary = Math.max(0, grossSalary - totalDeduction + bonus);

  return {
    staffId: params.staffId,
    staffName: params.staffName,
    phone: params.phone,
    period,
    periodLabel,
    baseSalary: profile.base_salary ?? 0,
    mealAllowance,
    transportAllowance,
    overtimeMinutes,
    overtimePay,
    grossSalary,
    bonus,
    lateDeduction,
    kasbonDeduction: kasbonDeduction ?? 0,
    totalDeduction,
    netSalary,
    lateMinutes,
    attendanceCount: params.attendanceCount,
    notes: params.notes,
  };
}

// ── WhatsApp slip formatter ───────────────────────────────────────────────────

const rp = (n: number) => `Rp ${n.toLocaleString('id-ID')}`;

export function buildWhatsAppSlipText(
  slip: PayslipData,
  outletName: string,
): string {
  return [
    `*SLIP GAJI — ${outletName.toUpperCase()}*`,
    `Periode: *${slip.periodLabel}*`,
    `Karyawan: ${slip.staffName}`,
    ``,
    `*PENDAPATAN*`,
    `Gaji Pokok       : ${rp(slip.baseSalary)}`,
    slip.mealAllowance > 0 ? `Tunjangan Makan  : ${rp(slip.mealAllowance)}` : null,
    slip.transportAllowance > 0 ? `Tunjangan Trans. : ${rp(slip.transportAllowance)}` : null,
    slip.overtimePay > 0 ? `Lembur           : ${rp(slip.overtimePay)} (${slip.overtimeMinutes} mnt)` : null,
    slip.bonus > 0 ? `Bonus            : ${rp(slip.bonus)}` : null,
    `Gaji Kotor       : *${rp(slip.grossSalary + slip.bonus)}*`,
    ``,
    `*POTONGAN*`,
    slip.lateDeduction > 0 ? `Keterlambatan    : -${rp(slip.lateDeduction)} (${slip.lateMinutes} mnt)` : null,
    slip.kasbonDeduction > 0 ? `Kasbon           : -${rp(slip.kasbonDeduction)}` : null,
    slip.totalDeduction === 0 ? `(tidak ada potongan)` : null,
    ``,
    `*TOTAL GAJI BERSIH: ${rp(slip.netSalary)}*`,
    slip.notes ? `\nCatatan: ${slip.notes}` : null,
    `\n_Terima kasih sudah bekerja keras!_ 🙏`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function buildWhatsAppSlipUrl(slip: PayslipData, outletName: string): string {
  const text = buildWhatsAppSlipText(slip, outletName);
  const phone = slip.phone
    ? slip.phone.replace(/\D/g, '').replace(/^0/, '62')
    : '';
  return phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(text)}`
    : `https://wa.me/?text=${encodeURIComponent(text)}`;
}
