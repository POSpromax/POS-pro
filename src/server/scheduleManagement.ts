import { jakartaDateKey } from '../utils/jakartaDate';
import { resolveHrBranchId } from './hrHome';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyApprovers, notifyUser } from './hrNotifications';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor } from './requestAuthorization';

/**
 * Jadwal shift per tanggal + tukar shift.
 *
 * Model: pola mingguan lama (`staff_schedules`) tetap ada sebagai cadangan,
 * tetapi jadwal operasional harian disimpan di `staff_shift_assignments`:
 * satu baris = satu orang, satu cabang, satu tanggal, dengan jam mulai/selesai
 * (dari template PAGI/SIANG/SORE atau jam manual). Karena cabang ikut disimpan,
 * orang yang sama bisa dijadwalkan rolling ke cabang berbeda pada hari berbeda.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const MANAGEMENT_ROLES = new Set(['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']);
const ASSIGNMENT_STATUS = new Set(['SCHEDULED', 'SWAPPED', 'OFF', 'CANCELLED']);
const MAX_RANGE_DAYS = 62;
const MAX_BULK_ASSIGNMENTS = 120;

export interface SchedulePayload {
  branchId?: string;
  action?: string;
  from?: string;
  to?: string;
  userId?: string;
  templateId?: string;
  assignmentId?: string;
  requestId?: string;
  decision?: 'APPROVED' | 'REJECTED';
  reviewNote?: string;
  name?: string;
  startsAt?: string;
  endsAt?: string;
  graceMinutes?: number;
  isActive?: boolean;
  workDate?: string;
  label?: string;
  note?: string;
  status?: string;
  reason?: string;
  assignments?: Array<Record<string, unknown>>;
}

export interface ScheduleRequestResult {
  status: number;
  data: unknown;
}

const fail = (status: number, error: string): ScheduleRequestResult => ({ status, data: { error } });
const ok = (data: unknown): ScheduleRequestResult => ({ status: 200, data });

const todayIso = () => jakartaDateKey();
const addDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) => (
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
);
const normalizeTime = (value: unknown): string | null => {
  const text = String(value || '').trim().slice(0, 5);
  return TIME_PATTERN.test(text) ? text : null;
};
const clip = (value: unknown, max: number): string | null => {
  const text = String(value ?? '').trim();
  return text ? text.slice(0, max) : null;
};

type ScheduleRules = {
  minGapMinutes: number;
  maxSessionsPerDay: number;
  maxHoursPerDay: number;
  crossBranchEnabled: boolean;
};

const DEFAULT_RULES: ScheduleRules = { minGapMinutes: 15, maxSessionsPerDay: 4, maxHoursPerDay: 14, crossBranchEnabled: true };
const parseRules = (value: unknown): ScheduleRules => {
  const source = (value || {}) as Record<string, unknown>;
  const numeric = (key: keyof ScheduleRules, fallback: number, max: number) => {
    const parsed = Number(source[key]);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(0, Math.round(parsed))) : fallback;
  };
  return {
    minGapMinutes: numeric('minGapMinutes', DEFAULT_RULES.minGapMinutes, 240),
    maxSessionsPerDay: numeric('maxSessionsPerDay', DEFAULT_RULES.maxSessionsPerDay, 8),
    maxHoursPerDay: numeric('maxHoursPerDay', DEFAULT_RULES.maxHoursPerDay, 24),
    crossBranchEnabled: source.crossBranchEnabled !== false,
  };
};
const minuteOf = (time: string) => {
  const [hour, minute] = String(time || '00:00').split(':').map(Number);
  return (hour || 0) * 60 + (minute || 0);
};
const spanOf = (startsAt: string, endsAt: string) => {
  const start = minuteOf(startsAt);
  let end = minuteOf(endsAt);
  if (end <= start) end += 1440;
  return { start, end };
};

function validateAssignment(raw: Record<string, unknown>): { error?: string; row?: Record<string, unknown> } {
  const userId = String(raw.userId || '');
  const workDate = String(raw.workDate || '');
  const startsAt = normalizeTime(raw.startsAt);
  const endsAt = normalizeTime(raw.endsAt);
  const status = String(raw.status || 'SCHEDULED').toUpperCase();
  const templateId = raw.templateId ? String(raw.templateId) : '';
  if (!UUID_PATTERN.test(userId)) return { error: 'Karyawan tidak valid' };
  if (!DATE_PATTERN.test(workDate)) return { error: 'Tanggal jadwal tidak valid' };
  if (!startsAt || !endsAt) return { error: 'Jam mulai/selesai harus berformat HH:MM' };
  if (startsAt === endsAt) return { error: 'Jam mulai dan selesai tidak boleh sama' };
  if (!ASSIGNMENT_STATUS.has(status)) return { error: 'Status jadwal tidak valid' };
  if (templateId && !UUID_PATTERN.test(templateId)) return { error: 'Template shift tidak valid' };
  const grace = Math.round(Number(raw.graceMinutes) || 0);
  if (!Number.isFinite(grace) || grace < 0 || grace > 180) return { error: 'Toleransi telat 0–180 menit' };
  return {
    row: {
      user_id: userId,
      work_date: workDate,
      template_id: templateId || null,
      label: clip(raw.label, 30),
      starts_at: startsAt,
      ends_at: endsAt,
      spans_midnight: endsAt < startsAt,
      grace_minutes: grace,
      status,
      note: clip(raw.note, 200),
    },
  };
}

export async function handleScheduleRequest(
  method: string,
  payload: SchedulePayload,
  accessToken: string,
  admin: SupabaseClient,
): Promise<ScheduleRequestResult> {
  if (method !== 'GET' && method !== 'POST') return fail(405, 'Method not allowed');
  if (!accessToken) return fail(401, 'Sesi tidak tersedia');
  if (!payload.branchId || !UUID_PATTERN.test(payload.branchId)) return fail(400, 'Outlet tidak valid');

  const actor = await resolveBranchActor(
    admin,
    accessToken,
    payload.branchId,
    method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
  );
  if (!actor) return fail(401, 'Sesi telah berakhir atau tidak punya akses outlet');
  const canManage = MANAGEMENT_ROLES.has(actor.role);

  if (method === 'GET') {
    const from = DATE_PATTERN.test(String(payload.from || '')) ? String(payload.from) : todayIso();
    const to = DATE_PATTERN.test(String(payload.to || '')) ? String(payload.to) : addDays(from, 13);
    if (to < from) return fail(400, 'Rentang tanggal terbalik');
    if (daysBetween(from, to) > MAX_RANGE_DAYS) return fail(400, `Rentang maksimal ${MAX_RANGE_DAYS} hari`);

    let assignmentQuery = admin
      .from('staff_shift_assignments')
      .select('*')
      .eq('tenant_id', actor.tenantId)
      .eq('branch_id', payload.branchId)
      .gte('work_date', from)
      .lte('work_date', to)
      .order('work_date', { ascending: true })
      .order('starts_at', { ascending: true });
    if (!canManage) assignmentQuery = assignmentQuery.eq('user_id', actor.userId);
    else if (payload.userId && UUID_PATTERN.test(payload.userId)) assignmentQuery = assignmentQuery.eq('user_id', payload.userId);

    const [assignmentResult, templateResult, memberResult] = await Promise.all([
      assignmentQuery,
      admin
        .from('branch_shift_templates')
        .select('*')
        .eq('tenant_id', actor.tenantId)
        .eq('branch_id', payload.branchId)
        .eq('is_active', true)
        .order('starts_at', { ascending: true }),
      admin
        .from('branch_members')
        .select('user_id,role,is_active')
        .eq('branch_id', payload.branchId)
        .eq('is_active', true),
    ]);
    if (assignmentResult.error || templateResult.error) {
      return fail(500, 'Jadwal shift belum siap. Terapkan migrasi 202612140067 di Supabase.');
    }

    const memberIds = (memberResult.data || []).map((row: any) => row.user_id);
    // Pengaturan Karyawan (staff_schedules mingguan) → jadwal otomatis:
    // nama + hari kerja + jam shift langsung terisi di editor Jadwal Shift.
    const profileQuery = memberIds.length
      ? admin.from('user_profiles').select('user_id,display_name,is_active').in('user_id', memberIds)
      : Promise.resolve({ data: [] as any[] });
    const weeklyQuery = memberIds.length
      ? admin
          .from('staff_schedules')
          .select('user_id,weekday,starts_at,ends_at')
          .eq('branch_id', payload.branchId)
          .in('user_id', memberIds)
          .is('effective_date', null)
      : Promise.resolve({ data: [] as any[] });
    const [profileResult, weeklyResult] = await Promise.all([profileQuery, weeklyQuery]);
    const names = new Map<string, string>((profileResult.data || []).map((row: any) => [row.user_id, row.display_name]));
    const weeklyByUser = new Map<string, Array<{ weekday: number; starts_at: string; ends_at: string }>>();
    for (const row of ((weeklyResult.data || []) as Array<{ user_id: string; weekday: number; starts_at: string; ends_at: string }>)) {
      const list = weeklyByUser.get(row.user_id) || [];
      list.push(row);
      weeklyByUser.set(row.user_id, list);
    }
    const staff = (memberResult.data || [])
      .filter((row: any) => row.role !== 'SUPER_OWNER')
      .map((row: any) => {
        const weekly = weeklyByUser.get(row.user_id) || [];
        const workDays = Array.from(new Set(
          weekly.map((item) => Number(item.weekday)).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6),
        )).sort((left, right) => left - right);
        const firstShift = weekly.find((item) => item.starts_at && item.ends_at);
        return {
          userId: row.user_id,
          name: names.get(row.user_id) || 'Staff',
          role: row.role,
          workDays,
          shiftStart: firstShift ? String(firstShift.starts_at).slice(0, 5) : '',
          shiftEnd: firstShift ? String(firstShift.ends_at).slice(0, 5) : '',
        };
      });

    let swapQuery = admin
      .from('shift_swap_requests')
      .select('*')
      .eq('tenant_id', actor.tenantId)
      .eq('branch_id', payload.branchId)
      .order('created_at', { ascending: false })
      .limit(80);
    if (!canManage) swapQuery = swapQuery.eq('requester_user_id', actor.userId);

    const swapResult = await swapQuery;
    return ok({
      canManage,
      from,
      to,
      staff,
      assignments: assignmentResult.data || [],
      templates: templateResult.data || [],
      swapRequests: swapResult.error ? [] : (swapResult.data || []),
    });
  }

  const action = String(payload.action || '').toUpperCase();

  if (action === 'SAVE_TEMPLATE') {
    if (!canManage) return fail(403, 'Hanya manajemen yang dapat mengatur template shift');
    const name = clip(payload.name, 30);
    const startsAt = normalizeTime(payload.startsAt);
    const endsAt = normalizeTime(payload.endsAt);
    if (!name) return fail(400, 'Nama shift wajib diisi');
    if (!startsAt || !endsAt || startsAt === endsAt) return fail(400, 'Jam shift tidak valid');
    const grace = Math.round(Number(payload.graceMinutes) || 0);
    if (!Number.isFinite(grace) || grace < 0 || grace > 180) return fail(400, 'Toleransi telat 0–180 menit');
    const { data, error } = await admin
      .from('branch_shift_templates')
      .upsert({
        tenant_id: actor.tenantId,
        branch_id: payload.branchId,
        name,
        starts_at: startsAt,
        ends_at: endsAt,
        spans_midnight: endsAt < startsAt,
        grace_minutes: grace,
        is_active: payload.isActive !== false,
        created_by: actor.userId,
      }, { onConflict: 'branch_id,name' })
      .select('*')
      .single();
    if (error) return fail(500, 'Template shift tidak dapat disimpan');
    return ok({ template: data });
  }

  if (action === 'DELETE_TEMPLATE') {
    if (!canManage) return fail(403, 'Hanya manajemen yang dapat menghapus template shift');
    if (!payload.templateId || !UUID_PATTERN.test(payload.templateId)) return fail(400, 'Template tidak valid');
    const { error } = await admin
      .from('branch_shift_templates')
      .update({ is_active: false })
      .eq('id', payload.templateId)
      .eq('branch_id', payload.branchId)
      .eq('tenant_id', actor.tenantId);
    if (error) return fail(500, 'Template shift tidak dapat dinonaktifkan');
    return ok({ ok: true });
  }

  if (action === 'SAVE_ASSIGNMENT' || action === 'SAVE_ASSIGNMENTS') {
    if (!canManage) return fail(403, 'Hanya manajemen yang dapat menyusun jadwal');
    const rawList = action === 'SAVE_ASSIGNMENTS'
      ? (Array.isArray(payload.assignments) ? payload.assignments : [])
      : [{ ...payload }];
    if (!rawList.length) return fail(400, 'Tidak ada jadwal yang dikirim');
    if (rawList.length > MAX_BULK_ASSIGNMENTS) return fail(400, `Maksimal ${MAX_BULK_ASSIGNMENTS} jadwal per permintaan`);

    const rows: Array<Record<string, unknown>> = [];
    for (const raw of rawList) {
      const checked = validateAssignment(raw);
      if (checked.error || !checked.row) return fail(400, checked.error || 'Jadwal tidak valid');
      rows.push({ ...checked.row, tenant_id: actor.tenantId, branch_id: payload.branchId, created_by: actor.userId });
    }

    // Hanya anggota aktif cabang yang boleh dijadwalkan (rolling tetap boleh
    // selama ia sudah ditugaskan ke cabang tersebut di menu Karyawan).
    const userIds = [...new Set(rows.map((row) => String(row.user_id)))];
    const { data: members, error: memberError } = await admin
      .from('branch_members')
      .select('user_id')
      .eq('branch_id', payload.branchId)
      .eq('is_active', true)
      .in('user_id', userIds);
    if (memberError) return fail(500, 'Keanggotaan cabang tidak dapat diperiksa');
    const activeMembers = new Set((members || []).map((row: any) => row.user_id));
    const outsider = userIds.find((id) => !activeMembers.has(id));
    if (outsider) {
      return fail(400, 'Ada karyawan yang belum ditugaskan ke cabang ini. Tambahkan dulu di menu Karyawan (bisa lebih dari satu cabang).');
    }

    // ── Aturan kerja multi-lokasi (3 tempat dalam sehari) ────────────────────
    // Satu orang boleh dijadwalkan di beberapa cabang pada hari yang sama,
    // tetapi tidak boleh tumpang-tindih, harus ada jeda pindah tempat, dan
    // total jam/hari dibatasi kebijakan HR outlet.
    const [{ data: ruleRow }, { data: profileRows }] = await Promise.all([
      admin.from('branch_hr_config').select('schedule_rules').eq('branch_id', await resolveHrBranchId(admin, actor.tenantId, payload.branchId)).maybeSingle(),
      admin.from('user_profiles').select('user_id,display_name').in('user_id', userIds),
    ]);
    const rules = parseRules(ruleRow?.schedule_rules);
    const staffNames = new Map<string, string>((profileRows || []).map((row: any) => [row.user_id, row.display_name]));
    const staffLabel = (id: string) => staffNames.get(id) || 'Karyawan';
    const touchDates = [...new Set(rows.map((row) => String(row.work_date)))];
    const { data: existingRows } = await admin
      .from('staff_shift_assignments')
      .select('user_id,branch_id,work_date,starts_at,ends_at,status')
      .eq('tenant_id', actor.tenantId)
      .in('user_id', userIds)
      .in('work_date', touchDates);
    const replacedKeys = new Set(rows.map((row) => `${row.user_id}|${row.branch_id}|${row.work_date}`));
    const incomingRows = rows
      .filter((row) => row.status !== 'OFF' && row.status !== 'CANCELLED')
      .map((row) => ({
        user_id: String(row.user_id),
        branch_id: payload.branchId,
        work_date: String(row.work_date),
        starts_at: String(row.starts_at),
        ends_at: String(row.ends_at),
        status: String(row.status),
      }));
    const otherRows = (existingRows || [])
      .filter((row: any) => !replacedKeys.has(`${row.user_id}|${row.branch_id}|${row.work_date}`))
      .filter((row: any) => row.status !== 'OFF' && row.status !== 'CANCELLED');
    const combined = [...otherRows, ...incomingRows];
    const branchIds = [...new Set(combined.map((row: any) => row.branch_id))];
    const { data: branchRows } = branchIds.length
      ? await admin.from('branches').select('id,name').in('id', branchIds)
      : { data: [] as any[] };
    const branchNames = new Map<string, string>((branchRows || []).map((row: any) => [row.id, row.name]));
    const branchLabel = (id: string) => branchNames.get(id) || 'cabang lain';

    const byUserDate = new Map<string, any[]>();
    for (const row of combined) {
      const key = `${row.user_id}|${row.work_date}`;
      byUserDate.set(key, [...(byUserDate.get(key) || []), row]);
    }
    for (const [key, list] of byUserDate) {
      const [userId, workDate] = key.split('|');
      const sorted = list
        .map((row) => ({ ...row, span: spanOf(String(row.starts_at), String(row.ends_at)) }))
        .sort((a, b) => a.span.start - b.span.start);
      if (sorted.length > rules.maxSessionsPerDay) {
        return fail(400, `${staffLabel(userId)} dijadwalkan ${sorted.length} sesi pada ${workDate}; batas ${rules.maxSessionsPerDay} sesi/hari.`);
      }
      const distinctBranches = new Set(sorted.map((row) => row.branch_id));
      if (!rules.crossBranchEnabled && distinctBranches.size > 1) {
        return fail(400, `Kerja lintas cabang dimatikan di kebijakan HR; ${staffLabel(userId)} tidak boleh dijadwalkan di ${distinctBranches.size} cabang pada ${workDate}.`);
      }
      for (let index = 1; index < sorted.length; index += 1) {
        const previous = sorted[index - 1];
        const current = sorted[index];
        const gap = current.span.start - previous.span.end;
        if (gap < 0) {
          return fail(400, `Jadwal tumpang-tindih pada ${workDate}: ${staffLabel(userId)} masih di ${branchLabel(previous.branch_id)} ${String(previous.starts_at).slice(0, 5)}–${String(previous.ends_at).slice(0, 5)} saat shift ${branchLabel(current.branch_id)} ${String(current.starts_at).slice(0, 5)}–${String(current.ends_at).slice(0, 5)} dimulai.`);
        }
        if (gap < rules.minGapMinutes) {
          return fail(400, `Jeda pindah lokasi hanya ${gap} menit pada ${workDate} (minimal ${rules.minGapMinutes} menit). Geser jam mulai atau ubah kebijakan HR.`);
        }
      }
      const totalMinutes = sorted.reduce((total, row) => total + (row.span.end - row.span.start), 0);
      if (totalMinutes > rules.maxHoursPerDay * 60) {
        return fail(400, `Total jam kerja ${staffLabel(userId)} pada ${workDate} adalah ${(totalMinutes / 60).toFixed(1)} jam; batas ${rules.maxHoursPerDay} jam/hari.`);
      }
    }

    const { data, error } = await admin
      .from('staff_shift_assignments')
      .upsert(rows, { onConflict: 'branch_id,user_id,work_date' })
      .select('*');
    if (error) return fail(500, 'Jadwal shift tidak dapat disimpan. Pastikan migrasi 202612140067 sudah diterapkan.');
    return ok({ assignments: data || [] });
  }

  if (action === 'DELETE_ASSIGNMENT') {
    if (!canManage) return fail(403, 'Hanya manajemen yang dapat menghapus jadwal');
    if (!payload.assignmentId || !UUID_PATTERN.test(payload.assignmentId)) return fail(400, 'Jadwal tidak valid');
    const { error } = await admin
      .from('staff_shift_assignments')
      .delete()
      .eq('id', payload.assignmentId)
      .eq('branch_id', payload.branchId)
      .eq('tenant_id', actor.tenantId);
    if (error) return fail(500, 'Jadwal tidak dapat dihapus');
    return ok({ ok: true });
  }

  if (action === 'REQUEST_SWAP') {
    if (!payload.assignmentId || !UUID_PATTERN.test(payload.assignmentId)) return fail(400, 'Jadwal Anda tidak valid');
    if (!payload.templateId || !UUID_PATTERN.test(payload.templateId)) return fail(400, 'Jadwal rekan tidak valid');
    const reason = clip(payload.reason, 240);
    if (!reason || reason.length < 5) return fail(400, 'Alasan tukar shift minimal 5 karakter');

    const { data: own } = await admin
      .from('staff_shift_assignments')
      .select('id,user_id,work_date,status')
      .eq('id', payload.assignmentId)
      .eq('branch_id', payload.branchId)
      .maybeSingle();
    if (!own || own.user_id !== actor.userId) return fail(403, 'Anda hanya dapat menukar jadwal milik sendiri');
    if (own.status !== 'SCHEDULED') return fail(409, 'Jadwal ini sudah ditukar/dibatalkan');
    const { data: target } = await admin
      .from('staff_shift_assignments')
      .select('id,user_id,work_date,status')
      .eq('id', payload.templateId)
      .eq('branch_id', payload.branchId)
      .maybeSingle();
    if (!target) return fail(404, 'Jadwal rekan tidak ditemukan');
    if (target.user_id === actor.userId) return fail(400, 'Pilih jadwal rekan lain');
    if (target.work_date !== own.work_date) return fail(400, 'Tukar shift harus pada tanggal yang sama');

    const { data, error } = await admin
      .from('shift_swap_requests')
      .insert({
        tenant_id: actor.tenantId,
        branch_id: payload.branchId,
        requester_user_id: actor.userId,
        requester_assignment_id: own.id,
        target_assignment_id: target.id,
        reason,
        status: 'PENDING',
      })
      .select('*')
      .single();
    if (error) {
      if (String(error.code) === '23505') return fail(409, 'Sudah ada permintaan tukar yang menunggu untuk jadwal ini');
      return fail(500, 'Permintaan tukar shift tidak dapat disimpan');
    }
    await notifyApprovers(admin, {
      tenantId: actor.tenantId,
      branchId: payload.branchId,
      actorUserId: actor.userId,
      kind: 'SWAP_REQUEST',
      title: `Tukar shift · ${actor.displayName}`,
      body: `${own.work_date} — ${reason}`,
      refTable: 'shift_swap_requests',
      refId: data.id,
    });
    return { status: 201, data: { swapRequest: data } };
  }

  if (action === 'REVIEW_SWAP') {
    if (!canManage) return fail(403, 'Hanya manajemen yang dapat meninjau tukar shift');
    if (!payload.requestId || !UUID_PATTERN.test(payload.requestId)) return fail(400, 'Permintaan tidak valid');
    if (payload.decision !== 'APPROVED' && payload.decision !== 'REJECTED') return fail(400, 'Keputusan tidak valid');
    const { data, error } = await admin.rpc('approve_shift_swap', {
      p_request_id: payload.requestId,
      p_decision: payload.decision,
      p_reviewer: actor.userId,
      p_note: payload.reviewNote ? String(payload.reviewNote).slice(0, 200) : null,
    });
    if (error) {
      const message = String(error.message || '');
      if (message.includes('SWAP_SELF_REVIEW')) return fail(403, 'Permintaan tukar sendiri tidak boleh disetujui sendiri');
      if (message.includes('SWAP_HAS_ATTENDANCE')) return fail(409, 'Tidak bisa tukar: salah satu karyawan sudah absen di hari itu');
      if (message.includes('SWAP_ALREADY_PROCESSED')) return fail(409, 'Permintaan sudah diproses');
      if (message.includes('SWAP_DATE_MISMATCH')) return fail(400, 'Tanggal kedua jadwal berbeda');
      if (message.includes('SWAP_ASSIGNMENT_MISSING')) return fail(409, 'Jadwal sudah tidak ada');
      if (message.includes('SWAP_NOT_AUTHORIZED')) return fail(403, 'Tidak berwenang meninjau tukar shift ini');
      return fail(500, 'Tukar shift tidak dapat diproses');
    }
    const { data: swapRow } = await admin.from('shift_swap_requests').select('requester_user_id').eq('id', payload.requestId).maybeSingle();
    if (swapRow?.requester_user_id) {
      await notifyUser(admin, {
        tenantId: actor.tenantId,
        branchId: payload.branchId,
        actorUserId: actor.userId,
        kind: 'SWAP_REVIEWED',
        title: `Tukar shift ${payload.decision === 'APPROVED' ? 'disetujui' : 'ditolak'}`,
        body: `Oleh ${actor.displayName}`,
        refTable: 'shift_swap_requests',
        refId: payload.requestId,
      }, swapRow.requester_user_id);
    }
    return ok({ result: data });
  }

  return fail(400, 'Aksi jadwal tidak dikenal');
}
