import { jakartaDateKey } from '../utils/jakartaDate';
import { SESSION_STALE_MS } from './attendanceSession';
import { resolveHrBranchId } from './hrHome';
import type { SupabaseClient } from '@supabase/supabase-js';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';
import { dateRangeId, leaveLabel, notifyApprovers, notifyUser, rupiah } from './hrNotifications';
import { normalizeDisciplineRules } from '../utils/hrDiscipline';
import { computePerformanceGrade, normalizePenaltyCatalog } from '../utils/hrPerformance';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PERIOD_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const MANAGEMENT_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']);
const NON_PAYROLL_ROLES = new Set(['SUPER_OWNER', 'OWNER']);
const LEAVE_TYPES = new Set(['SICK', 'PERMIT', 'ANNUAL', 'UNPAID']);

type HrAction =
  | 'SUBMIT_LEAVE'
  | 'REVIEW_LEAVE'
  | 'SAVE_PAYROLL_PROFILE'
  | 'SAVE_HR_CONFIG'
  | 'SAVE_PAYROLL_ADJUSTMENT'
  | 'REQUEST_KASBON'
  | 'REVIEW_KASBON'
  | 'DEDUCT_KASBON'
  | 'FINALIZE_PAYROLL_PERIOD'
  | 'MARK_PAYROLL_PAID'
  | 'LOCK_PAYROLL_PERIOD'
  | 'ISSUE_DISCIPLINE_WARNING'
  | 'ACKNOWLEDGE_DISCIPLINE_WARNING'
  | 'UPDATE_DISCIPLINE_WARNING'
  | 'ADD_PENALTY'
  | 'UPDATE_PENALTY_STATUS'
  | 'SAVE_PERFORMANCE_REVIEW';

interface LatePenaltyTier { maxMinutes: number; amount: number }

// Potongan telat bertingkat: cari tier pertama yang menampung menit telat;
// bila melebihi semua batas, pakai tier terakhir (tarif maksimum).
const tierPenalty = (lateMinutes: number, tiers: LatePenaltyTier[]): number => {
  if (lateMinutes <= 0 || !tiers.length) return 0;
  const sorted = [...tiers].sort((a, b) => a.maxMinutes - b.maxMinutes);
  const hit = sorted.find((t) => lateMinutes <= t.maxMinutes);
  return Math.round(Number((hit || sorted[sorted.length - 1]).amount) || 0);
};
const normalizeTiers = (raw: any): LatePenaltyTier[] => (Array.isArray(raw) ? raw : [])
  .map((t: any) => ({ maxMinutes: Math.round(Number(t?.maxMinutes) || 0), amount: Math.round(Number(t?.amount) || 0) }))
  .filter((t) => t.maxMinutes > 0 && t.amount >= 0)
  .slice(0, 6);

interface HrPayload {
  branchId?: string;
  action?: HrAction;
  leaveType?: string;
  startDate?: string;
  endDate?: string;
  reason?: string;
  attachmentPublicId?: string;
  attachmentUrl?: string;
  requestId?: string;
  status?: 'APPROVED' | 'REJECTED';
  reviewNote?: string;
  userId?: string;
  baseSalary?: number;
  mealAllowance?: number;
  transportAllowance?: number;
  overtimeHourlyRate?: number;
  lateDeductionPerMinute?: number;
  leaveReasons?: Array<{ code?: string; label?: string; enabled?: boolean; paid?: boolean }>;
  latePenaltyGraceMinutes?: number;
  latePenaltyTiers?: Array<{ maxMinutes?: number; amount?: number }>;
  overtimeMinMinutes?: number;
  workingDays?: number[];
  amount?: number;
  bonus?: number;
  note?: string;
  deductMonth?: string;
  kasbonId?: string;
  period?: string;
  // scope=ALL: rekap KONSOLIDASI seluruh cabang yang dikelola aktor (BACA saja).
  scope?: string;
  // Aturan disiplin & peringatan karyawan (migration 078).
  disciplineRules?: unknown;
  warningId?: string;
  level?: number;
  code?: string;
  title?: string;
  message?: string;
  consequence?: string;
  metrics?: Record<string, unknown>;
  recommendedAction?: string;
  warningStatus?: 'ACTIVE' | 'RESOLVED' | 'REVOKED';
  applyAction?: 'NONE' | 'REVOKE_ACCESS' | 'TERMINATE';
  notifyEmployee?: boolean;
  resolutionNote?: string;
  // Penalti custom & KPI Budaya Kerja (migration 085).
  penaltyCatalog?: unknown;
  penaltyId?: string;
  penaltyStatus?: 'ACTIVE' | 'WAIVED';
  category?: string;
  label?: string;
  points?: number;
  occurredDate?: string;
  notes?: string;
  cleanlinessScore?: number;
  neatnessScore?: number;
  hospitalityScore?: number;
  sopScore?: number;
  attendanceScore?: number;
}

export interface HrRequestResult { status: number; data: unknown }
const fail = (status: number, error: string): HrRequestResult => ({ status, data: { error } });

const safePeriod = (period?: string) => Boolean(period && PERIOD_PATTERN.test(period));

const localParts = (iso: string, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
  };
};

const localPeriod = (iso: string, timeZone: string) => {
  const p = localParts(iso, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}`;
};

const localDateKey = (iso: string, timeZone: string) => {
  const p = localParts(iso, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

const periodQueryBounds = (period: string) => {
  const [year, month] = period.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  // Buffer covers common timezone offsets; exact membership is filtered in JS.
  return {
    from: new Date(start.getTime() - 36 * 60 * 60 * 1000).toISOString(),
    to: new Date(end.getTime() + 36 * 60 * 60 * 1000).toISOString(),
  };
};

const mapAdvance = (row: any, name: string) => ({
  id: row.id,
  user_id: row.user_id,
  staffName: name,
  branch_id: row.branch_id,
  amount: Number(row.amount || 0),
  reason: row.note || 'Kasbon',
  status: row.status || 'APPROVED',
  requested_at: row.created_at,
  reviewed_by: row.reviewed_by || undefined,
  reviewed_at: row.reviewed_at || undefined,
  review_note: row.review_note || undefined,
  deduct_month: row.deduct_month || (row.advance_date ? String(row.advance_date).slice(0, 7) : undefined),
  deducted_at: row.deducted_at || undefined,
});


/** Cabang dalam tenant yang sama tempat aktor berperan manajemen aktif. */
async function hrManagedBranchIds(actorId: string, tenantId: string, admin: SupabaseClient): Promise<string[]> {
  const { data: memberships } = await admin
    .from('branch_members').select('branch_id,role,is_active')
    .eq('user_id', actorId).eq('is_active', true);
  // Owner mengelola SDM satu tenant. Keanggotaan owner bisa hanya tercatat
  // pada satu cabang, jadi jangan jadikan daftar membership sebagai batas HR.
  if ((memberships || []).some((r: any) => ['OWNER', 'SUPER_OWNER'].includes(r.role))) {
    const { data: tenantBranches } = await admin
      .from('branches').select('id').eq('tenant_id', tenantId).eq('is_active', true);
    return (tenantBranches || []).map((b: any) => b.id);
  }
  const ids = (memberships || []).filter((r: any) => MANAGEMENT_ROLES.has(r.role)).map((r: any) => r.branch_id);
  if (!ids.length) return [];
  const { data: branches } = await admin
    .from('branches').select('id').eq('tenant_id', tenantId).eq('is_active', true).in('id', ids);
  return (branches || []).map((b: any) => b.id);
}
export async function handleHrRequest(
  method: string,
  payload: HrPayload,
  accessToken: string,
  admin: SupabaseClient,
): Promise<HrRequestResult> {
  if (!['GET', 'POST', 'PATCH'].includes(method)) return fail(405, 'Method not allowed');
  if (!accessToken) return fail(401, 'Sesi telah berakhir');
  if (!payload.branchId || !UUID_PATTERN.test(payload.branchId)) return fail(400, 'Outlet tidak valid');

  const actor = await resolveBranchActor(
    admin,
    accessToken,
    payload.branchId,
    method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
  );
  if (!actor) return fail(401, 'Sesi telah berakhir');
  const { data: branch } = await admin
    .from('branches').select('tenant_id,name,timezone,is_active').eq('id', payload.branchId).maybeSingle();
  if (!branch?.is_active || actor.tenantId !== branch.tenant_id) {
    return fail(403, 'Akun tidak memiliki akses ke outlet ini');
  }
  const actorId = actor.userId;
  const profile = { tenant_id: actor.tenantId, display_name: actor.displayName };
  const membership = { role: actor.role };
  const isManagement = MANAGEMENT_ROLES.has(membership.role);
  let timeZone = branch.timezone || 'Asia/Jakarta';

  // Penggajian & kebijakan HR SATU per tenant (migration 074): semuanya
  // tersimpan di cabang HR, dari cabang mana pun aplikasi dibuka.
  const hrBranchId = await resolveHrBranchId(admin, profile.tenant_id, payload.branchId as string);
  const PAYROLL_ACTIONS = new Set([
    'SAVE_PAYROLL_PROFILE', 'SAVE_HR_CONFIG', 'SAVE_PAYROLL_ADJUSTMENT',
    'FINALIZE_PAYROLL_PERIOD', 'MARK_PAYROLL_PAID', 'LOCK_PAYROLL_PERIOD',
  ]);
  if (method === 'PATCH' && PAYROLL_ACTIONS.has(String(payload.action)) && hrBranchId !== payload.branchId) {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengatur payroll');
    const managed = await hrManagedBranchIds(actorId, profile.tenant_id, admin);
    if (!managed.includes(hrBranchId)) return fail(403, 'Penggajian dikelola dari cabang HR; akun Anda bukan manajemen di cabang tersebut');
    payload = { ...payload, branchId: hrBranchId };
    const { data: hrBranch } = await admin.from('branches').select('timezone').eq('id', hrBranchId).maybeSingle();
    timeZone = hrBranch?.timezone || timeZone;
  }

  // Izin & kasbon dipantau SATU lintas cabang. Persetujuan boleh dilakukan dari
  // cabang mana pun selama penyetuju juga manajemen di cabang asal pengajuan:
  // aksi lalu dijalankan dalam konteks cabang asal (validasi lain tetap sama).
  if (method === 'PATCH' && isManagement && ['REVIEW_LEAVE', 'REVIEW_KASBON', 'DEDUCT_KASBON'].includes(String(payload.action))) {
    const isLeave = payload.action === 'REVIEW_LEAVE';
    const rowId = isLeave ? payload.requestId : payload.kasbonId;
    if (rowId && UUID_PATTERN.test(rowId)) {
      const { data: origin } = await admin
        .from(isLeave ? 'leave_requests' : 'staff_advances')
        .select('branch_id')
        .eq('id', rowId)
        .maybeSingle();
      if (origin?.branch_id && origin.branch_id !== payload.branchId) {
        const managed = await hrManagedBranchIds(actorId, profile.tenant_id, admin);
        if (!managed.includes(origin.branch_id)) return fail(403, 'Anda bukan manajemen di cabang asal pengajuan ini');
        payload = { ...payload, branchId: origin.branch_id };
      }
    }
  }

  if (method === 'GET') {
    // KONSOLIDASI (baca saja): manajemen dapat melihat rekap seluruh cabang
    // yang dikelolanya. Aksi tulis payroll tetap terikat satu cabang.
    const consolidated = String(payload.scope || '').toUpperCase() === 'ALL' && isManagement;
    const scopeBranchIds = consolidated
      ? await hrManagedBranchIds(actorId, profile.tenant_id, admin)
      : [payload.branchId as string];
    // Payroll & kebijakan HR selalu dari cabang HR (satu per tenant).
    void scopeBranchIds;
    const branchScope = [hrBranchId];
    // Izin & kasbon SELALU gabungan lintas cabang (manajemen: cabang yang
    // dikelola; staf: pengajuannya sendiri di cabang mana pun). Payroll tetap
    // per cabang kecuali mode konsolidasi.
    let requestScope: string[];
    if (isManagement) {
      const managed = await hrManagedBranchIds(actorId, profile.tenant_id, admin);
      requestScope = managed.length ? managed : [payload.branchId as string];
    } else {
      const { data: ownBranches } = await admin.from('branches').select('id').eq('tenant_id', profile.tenant_id);
      requestScope = (ownBranches || []).map((row: any) => row.id);
    }
    if (!requestScope.includes(payload.branchId as string)) requestScope.push(payload.branchId as string);

    let leaveQuery = admin.from('leave_requests').select('*').in('branch_id', requestScope).order('created_at', { ascending: false }).limit(250);
    let payrollQuery = admin.from('payroll_profiles').select('*').in('branch_id', branchScope).order('updated_at', { ascending: false });
    let advanceQuery = admin.from('staff_advances').select('*').in('branch_id', requestScope).order('created_at', { ascending: false }).limit(500);
    if (!isManagement) {
      leaveQuery = leaveQuery.eq('user_id', actorId);
      payrollQuery = payrollQuery.eq('user_id', actorId);
      advanceQuery = advanceQuery.eq('user_id', actorId);
    }

    const periodQuery = admin.from('payroll_periods').select('*').in('branch_id', branchScope).order('period', { ascending: false }).limit(24);
    let snapshotQuery = admin.from('payroll_snapshots').select('*').in('branch_id', branchScope).order('period', { ascending: false }).limit(1000);
    if (safePeriod(payload.period)) snapshotQuery = snapshotQuery.eq('period', payload.period!);
    if (!isManagement) snapshotQuery = snapshotQuery.eq('user_id', actorId);

    let warningQuery = admin
      .from('hr_discipline_warnings')
      .select('*')
      .eq('tenant_id', profile.tenant_id)
      .order('issued_at', { ascending: false })
      .limit(200);
    if (!isManagement) warningQuery = warningQuery.eq('user_id', actorId);

    let penaltyQuery = admin
      .from('hr_penalties')
      .select('*')
      .eq('tenant_id', profile.tenant_id)
      .order('occurred_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);
    if (safePeriod(payload.period)) penaltyQuery = penaltyQuery.eq('period', payload.period!);
    if (!isManagement) penaltyQuery = penaltyQuery.eq('user_id', actorId);

    let reviewQuery = admin
      .from('hr_performance_reviews')
      .select('*')
      .eq('tenant_id', profile.tenant_id)
      .order('period', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(400);
    if (!isManagement) reviewQuery = reviewQuery.eq('user_id', actorId);

    const postedPayrollQuery = isManagement
      ? admin
          .from('journal_entries')
          .select('source_id')
          .eq('tenant_id', profile.tenant_id)
          .eq('source', 'PAYROLL')
          .eq('status', 'POSTED')
          .limit(120)
      : Promise.resolve({ data: [] as any[], error: null });

    const [leaveResult, payrollResult, hrConfigResult, advanceResult, periodResult, snapshotResult, adjustmentResult, warningResult, penaltyResult, reviewResult, postedPayrollResult] = await Promise.all([
      leaveQuery,
      payrollQuery,
      admin.from('branch_hr_config').select('leave_reasons,late_penalty_grace_minutes,working_days,late_penalty_tiers,overtime_min_minutes,discipline_rules,penalty_catalog').eq('branch_id', hrBranchId).maybeSingle(),
      advanceQuery,
      periodQuery,
      snapshotQuery,
      admin.from('payroll_adjustments').select('user_id,period,bonus,note').in('branch_id', branchScope),
      warningQuery,
      penaltyQuery,
      reviewQuery,
      postedPayrollQuery,
    ]);
    // Fallback jika kolom penalty_catalog (migration 085) belum ada di DB produksi.
    const hrConfigFallback = hrConfigResult.error && ['42703', 'PGRST204'].includes(hrConfigResult.error.code || '')
      ? await admin.from('branch_hr_config').select('leave_reasons,late_penalty_grace_minutes,working_days,late_penalty_tiers,overtime_min_minutes,discipline_rules').eq('branch_id', hrBranchId).maybeSingle()
      : null;
    const disciplineTableReady = !warningResult.error || !['42P01', '42703', 'PGRST205'].includes(warningResult.error.code || '');
    const penaltiesTableReady = !penaltyResult.error || !['42P01', '42703', 'PGRST205'].includes(penaltyResult.error.code || '');
    const performanceTableReady = !reviewResult.error || !['42P01', '42703', 'PGRST205'].includes(reviewResult.error.code || '');
    if (leaveResult.error || payrollResult.error) return fail(500, 'Data HR belum siap. Terapkan migrasi HR terbaru di Supabase.');
    if (advanceResult.error && advanceResult.error.code !== '42P01' && advanceResult.error.code !== '42703') return fail(500, 'Data kasbon tidak dapat dimuat');
    if ((periodResult.error || snapshotResult.error) && !['42P01', '42703'].includes(periodResult.error?.code || snapshotResult.error?.code || '')) {
      return fail(500, 'Data periode payroll tidak dapat dimuat');
    }

    const leaveRequests = leaveResult.data || [];
    const payrollProfiles = payrollResult.data || [];
    const advances = advanceResult.data || [];
    const snapshots = snapshotResult.data || [];
    const warningRows = (warningResult.data || []) as any[];
    const penaltyRows = penaltiesTableReady ? ((penaltyResult.data || []) as any[]) : [];
    const reviewRows = performanceTableReady ? ((reviewResult.data || []) as any[]) : [];
    const postedPayrollPeriods = [...new Set(
      ((postedPayrollResult?.data || []) as any[])
        .map((row) => String(row.source_id || '').replace(/^PAYROLL:/, ''))
        .filter((p) => PERIOD_PATTERN.test(p)),
    )];
    const userIds = [...new Set([
      ...leaveRequests.map((row: any) => row.user_id),
      ...payrollProfiles.map((row: any) => row.user_id),
      ...advances.map((row: any) => row.user_id),
      ...snapshots.map((row: any) => row.user_id),
      ...warningRows.map((row: any) => row.user_id),
      ...penaltyRows.map((row: any) => row.user_id),
      ...reviewRows.map((row: any) => row.user_id),
    ])];
    const [{ data: users }, { data: payrollMemberships }] = userIds.length
      ? await Promise.all([
          admin.from('user_profiles').select('user_id,display_name').in('user_id', userIds),
          admin.from('branch_members').select('user_id,role,branch_id').in('branch_id', [...new Set([...branchScope, ...requestScope])]).in('user_id', userIds).eq('is_active', true),
        ])
      : [{ data: [] }, { data: [] }];
    const names = new Map((users || []).map((row: any) => [row.user_id, row.display_name]));
    const roles = new Map((payrollMemberships || []).map((row: any) => [`${row.user_id}:${row.branch_id}`, row.role]));
    const { data: requestBranches } = await admin.from('branches').select('id,name').in('id', [...new Set([...requestScope, hrBranchId])]);
    const requestBranchNames = new Map((requestBranches || []).map((row: any) => [row.id, row.name]));
    const isOperationalPayrollUser = (userId: string, branchId: string) => !NON_PAYROLL_ROLES.has(roles.get(`${userId}:${branchId}`) || '');
    const hrConfig = (hrConfigFallback?.data || hrConfigResult.data) as any;
    const visiblePayrollProfiles = payrollProfiles
      .filter((row: any) => isOperationalPayrollUser(row.user_id, row.branch_id))
      .map((row: any) => ({ ...row, staffName: names.get(row.user_id) || 'Staff', branchName: requestBranchNames.get(row.branch_id) || null }));
    const profileRowsByUser = new Map<string, any[]>();
    for (const row of visiblePayrollProfiles) {
      const rows = profileRowsByUser.get(row.user_id) || [];
      rows.push(row);
      profileRowsByUser.set(row.user_id, rows);
    }
    const payrollProfileConflicts = [...profileRowsByUser.entries()]
      .filter(([, rows]) => rows.length > 1)
      .map(([userId, rows]) => ({
        userId,
        staffName: names.get(userId) || 'Staff',
        branches: rows.map((row) => row.branchName || row.branch_id),
      }));

    return {
      status: 200,
      data: {
        canManage: isManagement,
        consolidated,
        leaveRequests: leaveRequests.map((row: any) => ({ ...row, staffName: names.get(row.user_id) || 'Staff', branchName: requestBranchNames.get(row.branch_id) || null })),
        payrollProfiles: visiblePayrollProfiles,
        payrollProfileConflicts,
        kasbonRecords: advances.filter((row: any) => isOperationalPayrollUser(row.user_id, row.branch_id)).map((row: any) => ({ ...mapAdvance(row, names.get(row.user_id) || 'Staff'), branchName: requestBranchNames.get(row.branch_id) || null })),
        payrollPeriods: periodResult.data || [],
        payrollSnapshots: snapshots.filter((row: any) => isOperationalPayrollUser(row.user_id, row.branch_id)),
        payrollAdjustments: (adjustmentResult.data || []).filter((row: any) => isOperationalPayrollUser(row.user_id, row.branch_id)),
        hrConfig: {
          leaveReasons: hrConfig?.leave_reasons || [
            { code: 'SICK', label: 'Sakit', enabled: true, paid: true },
            { code: 'PERMIT', label: 'Izin pribadi', enabled: true, paid: true },
            { code: 'ANNUAL', label: 'Cuti tahunan', enabled: true, paid: true },
            { code: 'UNPAID', label: 'Izin tanpa dibayar', enabled: true, paid: false },
          ],
          latePenaltyGraceMinutes: Number(hrConfig?.late_penalty_grace_minutes || 0),
          latePenaltyTiers: normalizeTiers(hrConfig?.late_penalty_tiers),
          overtimeMinMinutes: Number(hrConfig?.overtime_min_minutes ?? 30),
          workingDays: hrConfig?.working_days || [1, 2, 3, 4, 5, 6],
          disciplineRules: normalizeDisciplineRules(hrConfig?.discipline_rules),
          penaltyCatalog: normalizePenaltyCatalog(hrConfig?.penalty_catalog),
        },
        disciplineWarnings: warningRows.map((row: any) => ({
          ...row,
          staffName: names.get(row.user_id) || 'Staff',
        })),
        disciplineTableReady,
        penalties: penaltyRows.map((row: any) => ({
          ...row,
          amount: Number(row.amount || 0),
          points: Number(row.points || 0),
          staffName: names.get(row.user_id) || 'Staff',
        })),
        penaltiesTableReady,
        performanceReviews: reviewRows.map((row: any) => ({
          ...row,
          staffName: names.get(row.user_id) || 'Staff',
        })),
        performanceTableReady,
        postedPayrollPeriods,
      },
    };
  }

  if (method === 'POST' && payload.action === 'SUBMIT_LEAVE') {
    if (!payload.leaveType || !LEAVE_TYPES.has(payload.leaveType)) return fail(400, 'Jenis izin tidak valid');
    if (!payload.startDate || !payload.endDate || payload.endDate < payload.startDate) return fail(400, 'Rentang tanggal tidak valid');
    if (!payload.reason || payload.reason.trim().length < 5) return fail(400, 'Keterangan minimal 5 karakter');
    // Izin sakit tanpa bukti tidak bisa dipertanggungjawabkan saat sengketa gaji.
    if (payload.leaveType === 'SICK' && !payload.attachmentUrl) {
      return fail(400, 'Bukti (foto surat/foto kondisi) wajib dilampirkan untuk izin sakit');
    }
    const { data, error } = await admin.from('leave_requests').insert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      user_id: actorId,
      leave_type: payload.leaveType,
      start_date: payload.startDate,
      end_date: payload.endDate,
      reason: payload.reason.trim(),
      attachment_public_id: payload.attachmentPublicId || null,
      attachment_url: payload.attachmentUrl || null,
    }).select('*').single();
    if (error) return fail(500, 'Pengajuan izin tidak dapat disimpan');
    await notifyApprovers(admin, {
      tenantId: profile.tenant_id,
      branchId: payload.branchId,
      actorUserId: actorId,
      kind: 'LEAVE_REQUEST',
      title: `${leaveLabel(data.leave_type)} · ${profile.display_name}`,
      body: `${dateRangeId(data.start_date, data.end_date)} · ${branch.name} — ${data.reason}`,
      refTable: 'leave_requests',
      refId: data.id,
    });
    return { status: 201, data: { ...data, staffName: profile.display_name } };
  }

  if (method === 'POST' && payload.action === 'REQUEST_KASBON') {
    const targetUserId = isManagement && payload.userId && UUID_PATTERN.test(payload.userId) ? payload.userId : actorId;
    const amount = Math.round(Number(payload.amount));
    if (!Number.isFinite(amount) || amount <= 0) return fail(400, 'Nominal kasbon tidak valid');
    if (!payload.reason || payload.reason.trim().length < 3) return fail(400, 'Keterangan kasbon minimal 3 karakter');
    const deductMonth = safePeriod(payload.deductMonth) ? payload.deductMonth! : new Date().toISOString().slice(0, 7);
    // Kasbon dicatat di cabang HR (rumah penggajian tenant), dari cabang mana
    // pun karyawan mengajukan: batas 50%, periode, dan potongan payroll benar.
    const kasbonBranchId = hrBranchId;
    // Kasbon yang menunjuk periode yang sudah dibayar/dikunci tidak akan pernah
    // dipotong otomatis dan menyisakan piutang yang tak terlihat di payroll.
    const { data: deductPeriod } = await admin
      .from('payroll_periods')
      .select('status')
      .eq('tenant_id', profile.tenant_id)
      .eq('branch_id', kasbonBranchId)
      .eq('period', deductMonth)
      .maybeSingle();
    if (deductPeriod && ['PAID', 'LOCKED'].includes(String(deductPeriod.status))) {
      return fail(409, `Periode potong ${deductMonth} sudah ${deductPeriod.status === 'PAID' ? 'dibayar' : 'dikunci'}; pilih bulan berikutnya`);
    }
    const [{ data: targetMembership }, { data: payrollProfile }] = await Promise.all([
      admin.from('branch_members').select('user_id').eq('branch_id', payload.branchId).eq('user_id', targetUserId).eq('is_active', true).limit(1).maybeSingle(),
      admin.from('payroll_profiles').select('base_salary').eq('branch_id', kasbonBranchId).eq('user_id', targetUserId).maybeSingle(),
    ]);
    if (!targetMembership) return fail(404, 'Staff tidak aktif pada outlet ini');
    if (payrollProfile?.base_salary && amount > Number(payrollProfile.base_salary) * 0.5) {
      return fail(400, 'Nominal kasbon melebihi 50% gaji pokok');
    }
    const { data, error } = await admin.from('staff_advances').insert({
      tenant_id: profile.tenant_id,
      branch_id: kasbonBranchId,
      user_id: targetUserId,
      amount,
      note: payload.reason.trim(),
      advance_date: jakartaDateKey(),
      deduct_month: deductMonth,
      status: 'PENDING',
      created_by: actorId,
    }).select('*').single();
    if (error) return fail(500, 'Kasbon tidak dapat disimpan. Terapkan migrasi payroll terbaru.');
    if (targetUserId === actorId) {
      await notifyApprovers(admin, {
        tenantId: profile.tenant_id,
        branchId: payload.branchId,
        actorUserId: actorId,
        kind: 'KASBON_REQUEST',
        title: `Kasbon ${rupiah(amount)} · ${profile.display_name}`,
        body: `${branch.name} · potong ${deductMonth} — ${payload.reason.trim()}`,
        refTable: 'staff_advances',
        refId: data.id,
      });
    }
    return { status: 201, data };
  }

  if (method === 'PATCH' && payload.action === 'REVIEW_LEAVE') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat meninjau izin');
    if (!payload.requestId || !UUID_PATTERN.test(payload.requestId)) return fail(400, 'Pengajuan tidak valid');
    if (!payload.status || !['APPROVED', 'REJECTED'].includes(payload.status)) return fail(400, 'Status tinjauan tidak valid');
    // Pemisahan tugas: pengaju tidak boleh menyetujui pengajuannya sendiri.
    const { data: leaveRow } = await admin
      .from('leave_requests')
      .select('user_id')
      .eq('id', payload.requestId)
      .eq('branch_id', payload.branchId)
      .maybeSingle();
    if (!leaveRow) return fail(404, 'Pengajuan tidak ditemukan');
    if (leaveRow.user_id === actorId) return fail(403, 'Pengajuan sendiri tidak boleh disetujui sendiri; minta atasan lain meninjau');
    const { data, error } = await admin.from('leave_requests').update({
      status: payload.status,
      reviewer_user_id: actorId,
      reviewed_at: new Date().toISOString(),
      review_note: payload.reviewNote?.trim() || null,
      updated_at: new Date().toISOString(),
    }).eq('id', payload.requestId).eq('branch_id', payload.branchId).eq('status', 'PENDING').select('*').maybeSingle();
    if (error || !data) return fail(409, 'Pengajuan sudah diproses atau tidak ditemukan');
    await notifyUser(admin, {
      tenantId: profile.tenant_id,
      branchId: payload.branchId,
      actorUserId: actorId,
      kind: 'LEAVE_REVIEWED',
      title: `${leaveLabel(data.leave_type)} ${data.status === 'APPROVED' ? 'disetujui' : 'ditolak'}`,
      body: `${dateRangeId(data.start_date, data.end_date)} · oleh ${profile.display_name}${data.review_note ? ` — ${data.review_note}` : ''}`,
      refTable: 'leave_requests',
      refId: data.id,
    }, data.user_id);
    return { status: 200, data };
  }

  if (method === 'PATCH' && payload.action === 'REVIEW_KASBON') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat meninjau kasbon');
    if (!payload.kasbonId || !UUID_PATTERN.test(payload.kasbonId)) return fail(400, 'Kasbon tidak valid');
    if (!payload.status || !['APPROVED', 'REJECTED'].includes(payload.status)) return fail(400, 'Status kasbon tidak valid');
    // Pemisahan tugas: pemohon kasbon tidak boleh mengesahkan kasbonnya sendiri.
    const { data: advanceRow } = await admin
      .from('staff_advances')
      .select('user_id')
      .eq('id', payload.kasbonId)
      .eq('branch_id', payload.branchId)
      .maybeSingle();
    if (!advanceRow) return fail(404, 'Kasbon tidak ditemukan');
    if (advanceRow.user_id === actorId) return fail(403, 'Kasbon sendiri tidak boleh disetujui sendiri; minta atasan lain meninjau');
    const { data, error } = await admin.from('staff_advances').update({
      status: payload.status,
      reviewed_by: actorId,
      reviewed_at: new Date().toISOString(),
      review_note: payload.reviewNote?.trim() || null,
    }).eq('id', payload.kasbonId).eq('branch_id', payload.branchId).eq('status', 'PENDING').select('*').maybeSingle();
    if (error || !data) return fail(409, 'Kasbon sudah diproses atau tidak ditemukan');
    await notifyUser(admin, {
      tenantId: profile.tenant_id,
      branchId: payload.branchId,
      actorUserId: actorId,
      kind: 'KASBON_REVIEWED',
      title: `Kasbon ${rupiah(Number(data.amount || 0))} ${data.status === 'APPROVED' ? 'disetujui' : 'ditolak'}`,
      body: `Oleh ${profile.display_name}${data.review_note ? ` — ${data.review_note}` : ''}`,
      refTable: 'staff_advances',
      refId: data.id,
    }, data.user_id);
    return { status: 200, data };
  }

  if (method === 'PATCH' && payload.action === 'DEDUCT_KASBON') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat menandai potongan kasbon');
    if (!payload.kasbonId || !UUID_PATTERN.test(payload.kasbonId)) return fail(400, 'Kasbon tidak valid');
    const { data, error } = await admin.from('staff_advances').update({
      status: 'PAID',
      deducted_at: new Date().toISOString(),
    }).eq('id', payload.kasbonId).eq('branch_id', payload.branchId).eq('status', 'APPROVED').select('*').maybeSingle();
    if (error || !data) return fail(409, 'Kasbon belum disetujui atau sudah dipotong');
    return { status: 200, data };
  }

  if (method === 'PATCH' && payload.action === 'SAVE_PAYROLL_PROFILE') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengatur payroll');
    if (!payload.userId || !UUID_PATTERN.test(payload.userId)) return fail(400, 'Staff tidak valid');
    const amounts = [payload.baseSalary, payload.mealAllowance, payload.transportAllowance, payload.overtimeHourlyRate, payload.lateDeductionPerMinute];
    if (amounts.some((value) => !Number.isFinite(value) || Number(value) < 0)) return fail(400, 'Nilai payroll tidak valid');
    // Karyawan boleh tercatat di cabang mana pun dalam tenant (payroll satu).
    const { data: tenantBranchRowsForProfile } = await admin.from('branches').select('id').eq('tenant_id', profile.tenant_id);
    const { data: targetMemberships } = await admin.from('branch_members').select('user_id,role')
      .in('branch_id', (tenantBranchRowsForProfile || []).map((row: any) => row.id))
      .eq('user_id', payload.userId).eq('is_active', true);
    if (!targetMemberships?.length) return fail(404, 'Staff tidak aktif pada cabang mana pun');
    if (targetMemberships.some((row: any) => NON_PAYROLL_ROLES.has(row.role))) return fail(400, 'Akun Owner tidak termasuk payroll staff operasional');
    const { data, error } = await admin.from('payroll_profiles').upsert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      user_id: payload.userId,
      base_salary: Math.round(Number(payload.baseSalary)),
      meal_allowance: Math.round(Number(payload.mealAllowance)),
      transport_allowance: Math.round(Number(payload.transportAllowance)),
      overtime_hourly_rate: Math.round(Number(payload.overtimeHourlyRate)),
      late_deduction_per_minute: Math.round(Number(payload.lateDeductionPerMinute)),
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'tenant_id,branch_id,user_id' }).select('*').single();
    if (error) return fail(500, 'Konfigurasi payroll tidak dapat disimpan');
    return { status: 200, data };
  }

  if (method === 'PATCH' && payload.action === 'SAVE_HR_CONFIG') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengatur kebijakan HR');
    const reasons = Array.isArray(payload.leaveReasons) ? payload.leaveReasons : [];
    if (!reasons.length || reasons.length > 4 || reasons.some((reason) => (
      !reason.code || !LEAVE_TYPES.has(reason.code)
      || !reason.label?.trim() || reason.label.trim().length > 40
    ))) return fail(400, 'Konfigurasi alasan izin tidak valid');
    const grace = Math.round(Number(payload.latePenaltyGraceMinutes));
    const workingDays = [...new Set((payload.workingDays || []).map(Number))].sort();
    if (!Number.isFinite(grace) || grace < 0 || grace > 180 || !workingDays.length || workingDays.some((day) => day < 0 || day > 6)) {
      return fail(400, 'Konfigurasi hari kerja atau toleransi telat tidak valid');
    }
    const normalizedReasons = reasons.map((reason) => ({
      code: reason.code,
      label: reason.label!.trim(),
      enabled: reason.enabled !== false,
      paid: reason.paid !== false,
    }));
    const tiers = normalizeTiers(payload.latePenaltyTiers);
    const overtimeMin = Math.round(Number(payload.overtimeMinMinutes ?? 30));
    if (!Number.isFinite(overtimeMin) || overtimeMin < 0 || overtimeMin > 480) {
      return fail(400, 'Ambang lembur harus antara 0–480 menit');
    }
    const disciplineRules = payload.disciplineRules !== undefined
      ? normalizeDisciplineRules(payload.disciplineRules)
      : null;
    const penaltyCatalog = payload.penaltyCatalog !== undefined
      ? normalizePenaltyCatalog(payload.penaltyCatalog)
      : null;
    const { error } = await admin.from('branch_hr_config').upsert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      leave_reasons: normalizedReasons,
      late_penalty_grace_minutes: grace,
      late_penalty_tiers: tiers,
      overtime_min_minutes: overtimeMin,
      working_days: workingDays,
      ...(disciplineRules ? { discipline_rules: disciplineRules } : {}),
      ...(penaltyCatalog ? { penalty_catalog: penaltyCatalog } : {}),
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'tenant_id,branch_id' });
    if (error) {
      return fail(500, disciplineRules
        ? 'Konfigurasi HR/disiplin tidak dapat disimpan. Pastikan migrasi 078 sudah diterapkan.'
        : 'Konfigurasi HR tidak dapat disimpan');
    }
    return { status: 200, data: { success: true } };
  }

  // ── Disiplin karyawan (migration 078) ─────────────────────────────────────
  if (method === 'PATCH' && payload.action === 'ISSUE_DISCIPLINE_WARNING') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat menerbitkan peringatan');
    const targetUserId = String(payload.userId || '');
    const period = String(payload.period || '');
    if (!UUID_PATTERN.test(targetUserId)) return fail(400, 'Staff tidak valid');
    if (!safePeriod(period)) return fail(400, 'Periode peringatan tidak valid');
    const level = Math.round(Number(payload.level));
    if (![1, 2, 3].includes(level)) return fail(400, 'Level peringatan tidak valid');
    const { data: target } = await admin
      .from('user_profiles').select('tenant_id,display_name').eq('user_id', targetUserId).maybeSingle();
    if (!target || target.tenant_id !== profile.tenant_id) return fail(404, 'Staff tidak ditemukan di tenant ini');
    const recommendedAction = ['NONE', 'REVOKE_ACCESS', 'TERMINATE'].includes(String(payload.recommendedAction || ''))
      ? String(payload.recommendedAction) : 'NONE';
    const now = new Date().toISOString();
    const title = String(payload.title || '').trim().slice(0, 120) || `Peringatan Disiplin ${level}`;
    const message = String(payload.message || '').trim().slice(0, 600);
    const consequence = String(payload.consequence || '').trim().slice(0, 300);
    const { data: warning, error } = await admin.from('hr_discipline_warnings').upsert({
      tenant_id: profile.tenant_id,
      user_id: targetUserId,
      period,
      level,
      code: String(payload.code || `SP${level}`).trim().toUpperCase().slice(0, 12),
      title,
      message,
      consequence,
      metrics: payload.metrics && typeof payload.metrics === 'object' ? payload.metrics : {},
      recommended_action: recommendedAction,
      status: 'ACTIVE',
      issued_by: actorId,
      issued_at: now,
      updated_at: now,
    }, { onConflict: 'tenant_id,user_id,period,level' }).select('*').single();
    if (error || !warning) {
      return fail(500, 'Peringatan disiplin gagal disimpan. Pastikan migrasi 078 sudah diterapkan.');
    }
    if (payload.notifyEmployee !== false) {
      await notifyUser(admin, {
        tenantId: profile.tenant_id,
        branchId: hrBranchId,
        actorUserId: actorId,
        kind: 'DISCIPLINE_WARNING',
        title: `Peringatan Disiplin ${warning.code}: ${warning.title}`.slice(0, 120),
        body: warning.message || warning.title,
        refTable: 'hr_discipline_warnings',
        refId: warning.id,
      }, targetUserId);
    }
    return { status: 200, data: { warning } };
  }

  if (method === 'PATCH' && payload.action === 'ACKNOWLEDGE_DISCIPLINE_WARNING') {
    const warningId = String(payload.warningId || '');
    if (!UUID_PATTERN.test(warningId)) return fail(400, 'Peringatan tidak valid');
    const { data: warning } = await admin
      .from('hr_discipline_warnings').select('id,user_id,tenant_id').eq('id', warningId).maybeSingle();
    if (!warning || warning.tenant_id !== profile.tenant_id || warning.user_id !== actorId) {
      return fail(404, 'Peringatan tidak ditemukan');
    }
    const now = new Date().toISOString();
    const { error } = await admin.from('hr_discipline_warnings')
      .update({ status: 'ACKNOWLEDGED', acknowledged_at: now, updated_at: now })
      .eq('id', warningId).eq('user_id', actorId);
    if (error) return fail(500, 'Konfirmasi peringatan gagal disimpan');
    return { status: 200, data: { success: true } };
  }

  if (method === 'PATCH' && payload.action === 'UPDATE_DISCIPLINE_WARNING') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengubah peringatan');
    const warningId = String(payload.warningId || '');
    if (!UUID_PATTERN.test(warningId)) return fail(400, 'Peringatan tidak valid');
    const { data: warning } = await admin
      .from('hr_discipline_warnings').select('*').eq('id', warningId).eq('tenant_id', profile.tenant_id).maybeSingle();
    if (!warning) return fail(404, 'Peringatan tidak ditemukan');
    const applyAction = ['NONE', 'REVOKE_ACCESS', 'TERMINATE'].includes(String(payload.applyAction || ''))
      ? String(payload.applyAction) : 'NONE';
    const nextStatus = applyAction !== 'NONE'
      ? 'RESOLVED'
      : payload.warningStatus === 'RESOLVED' || payload.warningStatus === 'REVOKED' || payload.warningStatus === 'ACTIVE'
        ? payload.warningStatus
        : null;
    if (!nextStatus) return fail(400, 'Status peringatan tidak valid');
    const now = new Date().toISOString();
    let actionNote = '';
    if (applyAction !== 'NONE') {
      if (warning.user_id === actorId) return fail(400, 'Tidak dapat menindak akun sendiri');
      const { data: memberships } = await admin
        .from('branch_members').select('branch_id,role').eq('user_id', warning.user_id);
      const { data: tenantBranches } = await admin.from('branches').select('id').eq('tenant_id', profile.tenant_id);
      const tenantBranchIds = new Set((tenantBranches || []).map((row: any) => row.id));
      const targetMemberships = (memberships || []).filter((row: any) => tenantBranchIds.has(row.branch_id));
      if (targetMemberships.some((row: any) => MANAGEMENT_ROLES.has(row.role))) {
        return fail(400, 'Akun manajemen/owner tidak dapat dicabut melalui peringatan disiplin');
      }
      const branchIds = targetMemberships.map((row: any) => row.branch_id);
      if (branchIds.length) {
        const { error: deactivateError } = await admin.from('branch_members')
          .update({ is_active: false }).eq('user_id', warning.user_id).in('branch_id', branchIds);
        if (deactivateError) return fail(500, 'Akses karyawan gagal dicabut');
      }
      if (applyAction === 'TERMINATE') {
        const { error: terminateError } = await admin.from('user_profiles')
          .update({ is_active: false }).eq('user_id', warning.user_id).eq('tenant_id', profile.tenant_id);
        if (terminateError) return fail(500, 'Profil karyawan gagal dinonaktifkan. Coba lagi.');
        actionNote = 'Pemutusan kerja: akses & profil karyawan dinonaktifkan.';
      } else {
        actionNote = 'Akses karyawan dicabut dari seluruh cabang.';
      }
    }
    const resolutionNote = String(payload.resolutionNote || '').trim().slice(0, 300)
      || actionNote
      || (nextStatus === 'RESOLVED' ? 'Peringatan diselesaikan.' : '');
    const { error } = await admin.from('hr_discipline_warnings').update({
      status: nextStatus,
      resolved_at: nextStatus === 'ACTIVE' ? null : now,
      resolved_by: nextStatus === 'ACTIVE' ? null : actorId,
      resolution_note: resolutionNote || null,
      updated_at: now,
    }).eq('id', warningId);
    if (error) return fail(500, 'Status peringatan gagal diperbarui');
    return { status: 200, data: { success: true, status: nextStatus, actionApplied: applyAction } };
  }

  // ── Penalti Custom (Tidak Pakai Seragam, Atribut, SOP) & KPI Budaya Kerja ──
  if (method === 'POST' && payload.action === 'ADD_PENALTY') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mencatat penalti');
    const targetUserId = String(payload.userId || '');
    const period = String(payload.period || '');
    if (!UUID_PATTERN.test(targetUserId)) return fail(400, 'Staff tidak valid');
    if (!safePeriod(period)) return fail(400, 'Periode penalti tidak valid');
    const label = String(payload.label || '').trim().slice(0, 120);
    if (!label) return fail(400, 'Jenis/nama penalti wajib diisi');
    const amount = Math.max(0, Math.round(Number(payload.amount) || 0));
    const points = Math.max(0, Math.min(50, Math.round(Number(payload.points ?? 5))));
    const occurredDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(payload.occurredDate || ''))
      ? String(payload.occurredDate)
      : jakartaDateKey();
    const category = String(payload.category || 'LAINNYA').trim().toUpperCase().slice(0, 48);
    const notes = String(payload.notes || '').trim().slice(0, 400);

    const { data: inserted, error } = await admin.from('hr_penalties').insert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      user_id: targetUserId,
      period,
      occurred_date: occurredDate,
      category,
      label,
      amount,
      points,
      notes,
      status: 'ACTIVE',
      created_by: actorId,
      updated_at: new Date().toISOString(),
    }).select('*').single();
    if (error || !inserted) {
      return fail(500, 'Penalti tidak dapat disimpan. Pastikan migrasi 085 sudah diterapkan.');
    }
    if (payload.notifyEmployee !== false) {
      const deductionText = amount > 0 ? ` · Potongan gaji ${rupiah(amount)}` : '';
      await notifyUser(admin, {
        tenantId: profile.tenant_id,
        branchId: payload.branchId!,
        actorUserId: actorId,
        kind: 'PENALTY_NOTICE',
        title: `Catatan Penalti: ${label}`,
        body: `Tanggal ${occurredDate}${deductionText}${points > 0 ? ` (-${points} poin grade)` : ''}${notes ? `. ${notes}` : ''}`,
        refTable: 'hr_penalties',
        refId: inserted.id,
      }, targetUserId);
    }
    return { status: 200, data: { penalty: inserted } };
  }

  if (method === 'PATCH' && payload.action === 'UPDATE_PENALTY_STATUS') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengubah status penalti');
    const penaltyId = String(payload.penaltyId || '');
    if (!UUID_PATTERN.test(penaltyId)) return fail(400, 'ID penalti tidak valid');
    const nextStatus = payload.penaltyStatus === 'WAIVED' ? 'WAIVED' : 'ACTIVE';
    const { error } = await admin.from('hr_penalties')
      .update({ status: nextStatus, updated_at: new Date().toISOString() })
      .eq('id', penaltyId)
      .eq('tenant_id', profile.tenant_id);
    if (error) return fail(500, 'Status penalti tidak dapat diperbarui');
    return { status: 200, data: { success: true } };
  }

  if (method === 'PATCH' && payload.action === 'SAVE_PERFORMANCE_REVIEW') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat menilai KPI & budaya kerja');
    const targetUserId = String(payload.userId || '');
    const period = String(payload.period || '');
    if (!UUID_PATTERN.test(targetUserId)) return fail(400, 'Staff tidak valid');
    if (!safePeriod(period)) return fail(400, 'Periode penilaian tidak valid');

    const { data: activePenalties } = await admin.from('hr_penalties')
      .select('points')
      .eq('tenant_id', profile.tenant_id)
      .eq('user_id', targetUserId)
      .eq('period', period)
      .eq('status', 'ACTIVE');
    const penaltyPoints = (activePenalties || []).reduce((sum: number, row: any) => sum + Number(row.points || 0), 0);

    const attendanceScore = Math.max(0, Math.min(100, Math.round(Number(payload.attendanceScore ?? 100))));
    const cleanlinessScore = Math.max(0, Math.min(100, Math.round(Number(payload.cleanlinessScore ?? 80))));
    const neatnessScore = Math.max(0, Math.min(100, Math.round(Number(payload.neatnessScore ?? 80))));
    const hospitalityScore = Math.max(0, Math.min(100, Math.round(Number(payload.hospitalityScore ?? 80))));
    const sopScore = Math.max(0, Math.min(100, Math.round(Number(payload.sopScore ?? 80))));
    const gradeResult = computePerformanceGrade({
      attendanceScore,
      cleanlinessScore,
      neatnessScore,
      hospitalityScore,
      sopScore,
      penaltyPoints,
    });
    const notes = String(payload.notes || '').trim().slice(0, 500);
    const nowIso = new Date().toISOString();

    const { data: saved, error } = await admin.from('hr_performance_reviews').upsert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      user_id: targetUserId,
      period,
      cleanliness_score: cleanlinessScore,
      neatness_score: neatnessScore,
      hospitality_score: hospitalityScore,
      sop_score: sopScore,
      attendance_score: attendanceScore,
      penalty_points: Math.min(100, penaltyPoints),
      total_score: gradeResult.totalScore,
      discipline_grade: gradeResult.grade,
      notes,
      evaluated_by: actorId,
      notified_at: payload.notifyEmployee !== false ? nowIso : null,
      updated_at: nowIso,
    }, { onConflict: 'tenant_id,user_id,period' }).select('*').single();
    if (error || !saved) {
      return fail(500, 'Penilaian kinerja tidak dapat disimpan. Pastikan migrasi 085 sudah diterapkan.');
    }

    if (payload.notifyEmployee !== false) {
      await notifyUser(admin, {
        tenantId: profile.tenant_id,
        branchId: payload.branchId!,
        actorUserId: actorId,
        kind: 'PERFORMANCE_REVIEW',
        title: `Evaluasi Kinerja ${period}: ${gradeResult.label} (${gradeResult.totalScore}/100)`,
        body: `Kebersihan ${cleanlinessScore} · Kerapihan ${neatnessScore} · Hospitality ${hospitalityScore} · SOP ${sopScore} · Kehadiran ${attendanceScore}${penaltyPoints > 0 ? ` · Penalti -${penaltyPoints} poin` : ''}${notes ? `. Catatan: ${notes}` : ''}`,
        refTable: 'hr_performance_reviews',
        refId: saved.id,
      }, targetUserId);
    }
    return { status: 200, data: { review: saved } };
  }

  if (method === 'PATCH' && payload.action === 'SAVE_PAYROLL_ADJUSTMENT') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengatur bonus');
    if (!payload.userId || !UUID_PATTERN.test(payload.userId)) return fail(400, 'Staff tidak valid');
    if (!safePeriod(payload.period)) return fail(400, 'Periode tidak valid');
    const bonus = Math.max(0, Math.round(Number(payload.bonus) || 0));
    const { error } = await admin.from('payroll_adjustments').upsert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      period: payload.period,
      user_id: payload.userId,
      bonus,
      note: payload.note ? String(payload.note).slice(0, 200) : '',
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'branch_id,period,user_id' });
    if (error) return fail(500, 'Bonus tidak dapat disimpan. Terapkan migrasi payroll terbaru.');
    return { status: 200, data: { success: true } };
  }

  if (method === 'PATCH' && payload.action === 'FINALIZE_PAYROLL_PERIOD') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat memfinalisasi payroll');
    if (!safePeriod(payload.period)) return fail(400, 'Periode payroll tidak valid');
    const period = payload.period!;

    const { data: existingPeriod } = await admin.from('payroll_periods')
      .select('id,status')
      .eq('tenant_id', profile.tenant_id)
      .eq('branch_id', payload.branchId)
      .eq('period', period)
      .maybeSingle();
    if (existingPeriod?.status === 'LOCKED' || existingPeriod?.status === 'PAID') {
      return fail(409, 'Payroll yang sudah dibayar/dikunci tidak dapat dihitung ulang');
    }

    const [{ data: payrollProfiles, error: payrollError }, { data: hrConfig }] = await Promise.all([
      admin.from('payroll_profiles').select('*').eq('branch_id', payload.branchId).eq('is_active', true),
      admin.from('branch_hr_config').select('late_penalty_grace_minutes,late_penalty_tiers,overtime_min_minutes').eq('branch_id', payload.branchId).maybeSingle(),
    ]);
    const penaltyTiers = normalizeTiers(hrConfig?.late_penalty_tiers);
    const tiersActive = penaltyTiers.length > 0 && penaltyTiers.some((t) => t.amount > 0);
    const overtimeThreshold = Math.max(0, Number(hrConfig?.overtime_min_minutes ?? 30));
    if (payrollError) return fail(500, 'Profil payroll tidak dapat dimuat');
    if (!payrollProfiles?.length) return fail(400, 'Belum ada profil payroll aktif untuk outlet ini');

    const profileUserIds = payrollProfiles.map((row: any) => row.user_id);
    const { data: finalizeTenantBranches } = await admin.from('branches').select('id').eq('tenant_id', profile.tenant_id);
    const { data: payrollMemberships } = profileUserIds.length
      ? await admin.from('branch_members').select('user_id,role').in('branch_id', (finalizeTenantBranches || []).map((row: any) => row.id)).in('user_id', profileUserIds).eq('is_active', true)
      : { data: [] };
    // Aktif di cabang mana pun; dikecualikan bila ia owner di salah satunya.
    const activeStaff = new Set((payrollMemberships || []).map((row: any) => row.user_id));
    const ownerStaff = new Set((payrollMemberships || []).filter((row: any) => NON_PAYROLL_ROLES.has(row.role)).map((row: any) => row.user_id));
    const payableProfiles = payrollProfiles.filter((row: any) => activeStaff.has(row.user_id) && !ownerStaff.has(row.user_id));
    if (!payableProfiles.length) return fail(400, 'Belum ada staff operasional yang memiliki profil payroll aktif');

    const staffIds = payableProfiles.map((row: any) => row.user_id);
    const bounds = periodQueryBounds(period);
    // Absensi dipantau SATU lintas cabang: hari kerja karyawan rolling dihitung
    // di mana pun ia absen. Pengaman: hanya berlaku bila profil gaji aktifnya
    // ada di satu cabang; bila ada di beberapa cabang, tiap cabang menghitung
    // absen di cabangnya sendiri agar gaji tidak terhitung dua kali.
    const { data: otherProfiles } = await admin
      .from('payroll_profiles')
      .select('user_id')
      .in('user_id', staffIds)
      .neq('branch_id', payload.branchId)
      .eq('is_active', true);
    const multiBranchPayroll = new Set((otherProfiles || []).map((row: any) => row.user_id));
    const { data: tenantBranchRows } = await admin.from('branches').select('id,timezone').eq('tenant_id', profile.tenant_id);
    const tenantBranchIds = (tenantBranchRows || []).map((row: any) => row.id);
    const branchTimeZoneById = new Map<string, string>(
      (tenantBranchRows || []).map((row: any) => [row.id, row.timezone || timeZone]),
    );
    const [usersResult, attendanceResult, schedulesResult, assignmentsResult, advancesResult, adjustmentsResult, penaltiesResult] = await Promise.all([
      admin.from('user_profiles').select('user_id,display_name').in('user_id', staffIds),
      admin.from('attendance_events')
        .select('user_id,branch_id,event_type,occurred_at,schedule_id,assignment_id')
        .eq('tenant_id', profile.tenant_id)
        .in('user_id', staffIds)
        .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
        .gte('occurred_at', bounds.from)
        .lt('occurred_at', bounds.to)
        .order('occurred_at', { ascending: true }),
      admin.from('staff_schedules').select('id,starts_at,ends_at,grace_minutes,spans_midnight').in('branch_id', tenantBranchIds.length ? tenantBranchIds : [payload.branchId]),
      // Jadwal per tanggal (067) menggantikan pola mingguan untuk karyawan yang
      // memakai Jadwal Shift: payroll WAJIB membaca assignment agar telat/lembur
      // tidak dihitung nol hanya karena event tidak membawa schedule_id lama.
      admin.from('staff_shift_assignments')
        .select('id,user_id,starts_at,ends_at,spans_midnight,grace_minutes')
        .eq('tenant_id', profile.tenant_id)
        .in('user_id', staffIds)
        .gte('work_date', `${period}-01`)
        .lte('work_date', `${period}-31`),
      // Kasbon lintas cabang: baris menyimpan cabang asal pengajuan (audit
      // trail), tetapi potongan payroll tenant harus mengambil SEMUA kasbon
      // APPROVED karyawan pada bulan potong — bukan hanya yang diajukan di
      // cabang HR. Tanpa ini kasbon dari cabang lain tidak pernah dipotong.
      admin.from('staff_advances').select('user_id,amount').eq('tenant_id', profile.tenant_id).in('user_id', staffIds).eq('deduct_month', period).eq('status', 'APPROVED'),
      admin.from('payroll_adjustments').select('user_id,bonus').eq('branch_id', payload.branchId).eq('period', period),
      admin.from('hr_penalties')
        .select('user_id,label,category,amount,occurred_date')
        .eq('tenant_id', profile.tenant_id)
        .in('user_id', staffIds)
        .eq('period', period)
        .eq('status', 'ACTIVE'),
    ]);
    if (attendanceResult.error || schedulesResult.error || advancesResult.error) return fail(500, 'Data pendukung payroll tidak dapat dihitung');
    // Tabel assignment opsional bila migrasi 067 belum ada (data lama tetap jalan).
    const assignmentRows = assignmentsResult.error && ['42P01', '42703', 'PGRST205'].includes(assignmentsResult.error.code || '')
      ? []
      : (assignmentsResult.data || []);

    const names = new Map((usersResult.data || []).map((row: any) => [row.user_id, row.display_name]));
    const schedules = new Map((schedulesResult.data || []).map((row: any) => [row.id, row]));
    const assignments = new Map((assignmentRows || []).map((row: any) => [row.id, row]));
    const resolveEventSchedule = (event: any) => (
      event.assignment_id ? assignments.get(event.assignment_id) : undefined
    ) || (event.schedule_id ? schedules.get(event.schedule_id) : undefined);
    const bonusByStaff = new Map<string, number>((adjustmentsResult.data || []).map((row: any) => [row.user_id, Number(row.bonus || 0)]));
    // lateDayMinutes: menit telat PER HARI (untuk penalty bertingkat per kejadian).
    const attendanceByStaff = new Map<string, { dates: Set<string>; lateMinutes: number; overtimeMinutes: number; lateDayMinutes: number[] }>();
    // Tumpukan CLOCK_IN terbuka per staff: mendukung beberapa sesi dalam sehari
    // (mis. pindah cabang pagi→sore) tanpa saling menimpa.
    const openClockInsByStaff = new Map<string, any[]>();
    const policyGrace = Number(hrConfig?.late_penalty_grace_minutes || 0);

    const scheduleDurationMinutes = (schedule: any) => {
      if (!schedule?.starts_at || !schedule?.ends_at) return 0;
      const [startHour, startMinute] = String(schedule.starts_at).split(':').map(Number);
      const [endHour, endMinute] = String(schedule.ends_at).split(':').map(Number);
      const start = startHour * 60 + startMinute;
      const end = endHour * 60 + endMinute;
      const duration = end - start + (schedule.spans_midnight || end <= start ? 1440 : 0);
      return duration > 0 && duration <= 24 * 60 ? duration : 0;
    };

    const payrollEvents = (attendanceResult.data || []).filter((event: any) => (
      event.branch_id === payload.branchId || !multiBranchPayroll.has(event.user_id)
    ));
    for (const event of payrollEvents) {
      const stats = attendanceByStaff.get(event.user_id) || { dates: new Set<string>(), lateMinutes: 0, overtimeMinutes: 0, lateDayMinutes: [] as number[] };
      // Karyawan rolling bisa absen di cabang dengan zona waktu berbeda; pakai
      // zona cabang event (fallback zona cabang HR).
      const eventTimeZone = branchTimeZoneById.get(event.branch_id) || timeZone;
      const openStack = openClockInsByStaff.get(event.user_id) || [];

      if (event.event_type === 'CLOCK_IN') {
        // Only CLOCK_IN belonging to this local payroll month contributes attendance/late stats.
        if (localPeriod(event.occurred_at, eventTimeZone) === period) {
          stats.dates.add(localDateKey(event.occurred_at, eventTimeZone));
          const schedule = resolveEventSchedule(event);
          if (schedule?.starts_at) {
            const local = localParts(event.occurred_at, eventTimeZone);
            const eventMinutes = local.hour * 60 + local.minute;
            const [startHour, startMinute] = String(schedule.starts_at).split(':').map(Number);
            const startMinutes = startHour * 60 + startMinute;
            let delta = eventMinutes - startMinutes;
            if (schedule.spans_midnight && delta < -720) delta += 1440;
            const grace = Math.max(policyGrace, Number(schedule.grace_minutes || 0));
            const dayLate = Math.max(0, delta - grace);
            if (dayLate > 0) { stats.lateMinutes += dayLate; stats.lateDayMinutes.push(dayLate); }
          }
          openStack.push(event);
          openClockInsByStaff.set(event.user_id, openStack);
        }
      } else if (event.event_type === 'CLOCK_OUT') {
        // Pasangkan dengan CLOCK_IN terakhir yang masih terbuka (LIFO).
        const clockIn = openStack.pop();
        if (clockIn) {
          openClockInsByStaff.set(event.user_id, openStack);
          const actualMinutes = Math.round((new Date(event.occurred_at).getTime() - new Date(clockIn.occurred_at).getTime()) / 60000);
          const schedule = resolveEventSchedule(clockIn);
          const scheduledMinutes = scheduleDurationMinutes(schedule);
          // Clock-out > 18 jam = lupa absen pulang yang baru ditekan esok harinya,
          // bukan lembur (batas yang sama dengan sesi absensi).
          if (actualMinutes > 0 && actualMinutes * 60_000 <= SESSION_STALE_MS && scheduledMinutes > 0) {
            const dayOvertime = Math.max(0, actualMinutes - scheduledMinutes);
            // Lembur hanya dihitung bila mencapai ambang (mis. >= 30 menit).
            if (dayOvertime >= overtimeThreshold) stats.overtimeMinutes += dayOvertime;
          }
        }
      }
      attendanceByStaff.set(event.user_id, stats);
    }

    const advancesByStaff = new Map<string, number>();
    for (const advance of advancesResult.data || []) {
      advancesByStaff.set(advance.user_id, (advancesByStaff.get(advance.user_id) || 0) + Number(advance.amount || 0));
    }
    const otherPenaltyByStaff = new Map<string, { total: number; items: Array<{ label: string; amount: number; occurredDate: string }> }>();
    if (!penaltiesResult.error) {
      for (const pen of (penaltiesResult.data || []) as any[]) {
        const entry = otherPenaltyByStaff.get(pen.user_id) || { total: 0, items: [] };
        const amt = Math.max(0, Math.round(Number(pen.amount || 0)));
        entry.total += amt;
        entry.items.push({ label: String(pen.label || pen.category || 'Penalti'), amount: amt, occurredDate: String(pen.occurred_date || '') });
        otherPenaltyByStaff.set(pen.user_id, entry);
      }
    }

    const now = new Date().toISOString();
    const { data: periodRow, error: periodError } = await admin.from('payroll_periods').upsert({
      tenant_id: profile.tenant_id,
      branch_id: payload.branchId,
      period,
      status: existingPeriod?.status === 'FINALIZED' ? 'FINALIZED' : 'DRAFT',
      updated_at: now,
    }, { onConflict: 'tenant_id,branch_id,period' }).select('*').single();
    if (periodError || !periodRow) return fail(500, 'Periode payroll tidak dapat dibuat. Terapkan migrasi payroll terbaru.');

    const snapshots = payableProfiles.map((row: any) => {
      const stats = attendanceByStaff.get(row.user_id) || { dates: new Set<string>(), lateMinutes: 0, overtimeMinutes: 0, lateDayMinutes: [] as number[] };
      const base = Number(row.base_salary || 0);
      const meal = Number(row.meal_allowance || 0);
      const transport = Number(row.transport_allowance || 0);
      const overtimeMinutes = Math.max(0, Math.round(stats.overtimeMinutes));
      const overtimePay = Math.round((overtimeMinutes * Number(row.overtime_hourly_rate || 0)) / 60);
      const gross = base + meal + transport + overtimePay;
      // Penalty telat: bertingkat per kejadian bila tier aktif, jika tidak pakai
      // tarif per-menit lama (backward compatible).
      const lateDeduction = tiersActive
        ? stats.lateDayMinutes.reduce((sum, m) => sum + tierPenalty(m, penaltyTiers), 0)
        : Math.round(stats.lateMinutes * Number(row.late_deduction_per_minute || 0));
      const bonus = bonusByStaff.get(row.user_id) || 0;
      const kasbonDeduction = advancesByStaff.get(row.user_id) || 0;
      const otherPenalty = otherPenaltyByStaff.get(row.user_id) || { total: 0, items: [] };
      const totalDeduction = lateDeduction + otherPenalty.total + kasbonDeduction;
      return {
        tenant_id: profile.tenant_id,
        branch_id: payload.branchId,
        payroll_period_id: periodRow.id,
        period,
        user_id: row.user_id,
        staff_name: names.get(row.user_id) || 'Staff',
        base_salary: base,
        meal_allowance: meal,
        transport_allowance: transport,
        overtime_minutes: overtimeMinutes,
        overtime_pay: overtimePay,
        gross_salary: gross,
        attendance_count: stats.dates.size,
        late_minutes: stats.lateMinutes,
        late_deduction: lateDeduction,
        kasbon_deduction: kasbonDeduction,
        manual_adjustment: bonus,
        total_deduction: totalDeduction,
        net_salary: Math.max(0, gross - totalDeduction + bonus),
        calculation_meta: {
          payroll_profile_updated_at: row.updated_at,
          policy_grace_minutes: policyGrace,
          late_penalty_mode: tiersActive ? 'tiered' : 'per_minute',
          other_penalty_deduction: otherPenalty.total,
          other_penalty_items: otherPenalty.items,
          overtime_min_minutes: overtimeThreshold,
          bonus,
          overtime_source: 'paired_clock_duration_minus_schedule_duration',
          generated_at: now,
          timezone: timeZone,
        },
        updated_at: now,
      };
    });

    // One UPSERT statement is atomic and preserves the previous snapshot if the statement fails.
    const { data: savedSnapshots, error: snapshotError } = await admin.from('payroll_snapshots')
      .upsert(snapshots, { onConflict: 'payroll_period_id,user_id' })
      .select('*');
    if (snapshotError) return fail(500, 'Snapshot payroll tidak dapat disimpan');

    const currentUserIds = new Set(staffIds);
    const { data: existingSnapshots } = await admin.from('payroll_snapshots')
      .select('id,user_id')
      .eq('payroll_period_id', periodRow.id);
    const staleIds = (existingSnapshots || []).filter((row: any) => !currentUserIds.has(row.user_id)).map((row: any) => row.id);
    if (staleIds.length) {
      const { error: staleDeleteError } = await admin.from('payroll_snapshots').delete().in('id', staleIds);
      if (staleDeleteError) return fail(500, 'Snapshot staff nonaktif tidak dapat dibersihkan');
    }

    const { data: finalizedPeriod, error: finalizeError } = await admin.from('payroll_periods').update({
      status: 'FINALIZED',
      finalized_by: actorId,
      finalized_at: now,
      paid_by: null,
      paid_at: null,
      locked_by: null,
      locked_at: null,
      updated_at: now,
    }).eq('id', periodRow.id).select('*').single();
    if (finalizeError || !finalizedPeriod) return fail(500, 'Status periode payroll tidak dapat difinalisasi');
    return { status: 200, data: { period: finalizedPeriod, snapshots: savedSnapshots || [] } };
  }

  if (method === 'PATCH' && payload.action === 'MARK_PAYROLL_PAID') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat menandai payroll dibayar');
    if (!safePeriod(payload.period)) return fail(400, 'Periode payroll tidak valid');
    const now = new Date().toISOString();
    const { data: periodRow, error } = await admin.from('payroll_periods').update({
      status: 'PAID', paid_by: actorId, paid_at: now, updated_at: now,
    }).eq('branch_id', payload.branchId).eq('period', payload.period).eq('status', 'FINALIZED').select('*').maybeSingle();
    if (error || !periodRow) return fail(409, 'Payroll harus FINALIZED sebelum ditandai dibayar');
    const [{ data: snapshots }, { data: advances, error: advancesError }] = await Promise.all([
      admin.from('payroll_snapshots').select('user_id,kasbon_deduction').eq('payroll_period_id', periodRow.id),
      // Cocokkan kasbon lintas cabang (lihat catatan FINALIZE_PAYROLL_PERIOD):
      // potongan payroll diambil dari seluruh cabang asal pengajuan.
      admin.from('staff_advances').select('id,user_id,amount').eq('tenant_id', profile.tenant_id)
        .eq('deduct_month', payload.period).eq('status', 'APPROVED'),
    ]);
    if (advancesError) return fail(500, 'Kasbon periode ini tidak dapat dicocokkan ke snapshot payroll');
    const snapshotDeductions = new Map((snapshots || []).map((row: any) => [row.user_id, Number(row.kasbon_deduction || 0)]));
    const advancesByUser = new Map<string, Array<{ id: string; amount: number }>>();
    for (const row of (advances || []) as Array<{ id: string; user_id: string; amount: number }>) {
      const list = advancesByUser.get(row.user_id) || [];
      list.push({ id: row.id, amount: Number(row.amount || 0) });
      advancesByUser.set(row.user_id, list);
    }
    const matchedAdvanceIds: string[] = [];
    let unmatchedKasbonStaffCount = 0;
    for (const [userId, rows] of advancesByUser) {
      const totalApproved = rows.reduce((sum, row) => sum + row.amount, 0);
      const snapshotAmount = snapshotDeductions.get(userId);
      if (snapshotAmount !== undefined && Math.abs(snapshotAmount - totalApproved) < 0.5) {
        matchedAdvanceIds.push(...rows.map((row) => row.id));
      } else {
        unmatchedKasbonStaffCount += 1;
      }
    }
    if (matchedAdvanceIds.length) {
      const { error: advanceUpdateError } = await admin.from('staff_advances').update({ status: 'PAID', deducted_at: now })
        .in('id', matchedAdvanceIds).eq('tenant_id', profile.tenant_id).eq('status', 'APPROVED');
      if (advanceUpdateError) {
        return { status: 200, data: { ...periodRow, matchedKasbonCount: 0, unmatchedKasbonStaffCount, kasbonUpdateFailed: true } };
      }
    }
    return { status: 200, data: { ...periodRow, matchedKasbonCount: matchedAdvanceIds.length, unmatchedKasbonStaffCount, kasbonUpdateFailed: false } };
  }

  if (method === 'PATCH' && payload.action === 'LOCK_PAYROLL_PERIOD') {
    if (!isManagement) return fail(403, 'Hanya manajemen yang dapat mengunci payroll');
    if (!safePeriod(payload.period)) return fail(400, 'Periode payroll tidak valid');
    const now = new Date().toISOString();
    const { data: periodRow, error } = await admin.from('payroll_periods').update({
      status: 'LOCKED', locked_by: actorId, locked_at: now, updated_at: now,
    }).eq('branch_id', payload.branchId).eq('period', payload.period).eq('status', 'PAID').select('*').maybeSingle();
    if (error || !periodRow) return fail(409, 'Payroll harus berstatus PAID sebelum dikunci');
    return { status: 200, data: periodRow };
  }

  return fail(400, 'Aksi HR tidak valid');
}
