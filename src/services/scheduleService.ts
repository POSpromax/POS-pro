import { getSupabase } from '../lib/supabase';

/**
 * Jadwal shift per tanggal + tukar shift.
 * Semua panggilan lewat `/api/schedule` (server memvalidasi tenant, cabang,
 * keanggotaan aktif, dan peran manajemen sebelum menulis).
 */

export interface ShiftTemplate {
  id: string;
  branch_id: string;
  name: string;
  starts_at: string;
  ends_at: string;
  spans_midnight: boolean;
  grace_minutes: number;
  is_active: boolean;
}

export interface ShiftAssignment {
  id: string;
  branch_id: string;
  user_id: string;
  work_date: string;
  template_id: string | null;
  label: string | null;
  starts_at: string;
  ends_at: string;
  spans_midnight: boolean;
  grace_minutes: number;
  status: 'SCHEDULED' | 'SWAPPED' | 'OFF' | 'CANCELLED';
  note: string | null;
}

export interface ShiftSwapRequest {
  id: string;
  requester_user_id: string;
  requester_assignment_id: string;
  target_assignment_id: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  review_note?: string | null;
  created_at: string;
}

export interface ScheduleStaff {
  userId: string;
  name: string;
  role: string;
  /** Pengaturan Karyawan (mingguan): 0=Minggu..6=Sabtu. */
  workDays?: number[];
  shiftStart?: string;
  shiftEnd?: string;
}

export interface ScheduleData {
  canManage: boolean;
  from: string;
  to: string;
  staff: ScheduleStaff[];
  assignments: ShiftAssignment[];
  templates: ShiftTemplate[];
  swapRequests: ShiftSwapRequest[];
}

export interface AssignmentInput {
  userId: string;
  workDate: string;
  startsAt: string;
  endsAt: string;
  templateId?: string | null;
  label?: string | null;
  graceMinutes?: number;
  status?: 'SCHEDULED' | 'SWAPPED' | 'OFF' | 'CANCELLED';
  note?: string | null;
}

async function requestSchedule(method: 'GET' | 'POST', body: Record<string, unknown>): Promise<any> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sesi telah berakhir');
  const query = method === 'GET' ? `?${new URLSearchParams(body as Record<string, string>).toString()}` : '';
  const response = await fetch(`/api/schedule${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Operasi jadwal gagal');
  return payload;
}

export const loadSchedule = (params: {
  branchId: string;
  from: string;
  to: string;
  userId?: string;
}): Promise<ScheduleData> => requestSchedule('GET', params as unknown as Record<string, unknown>);

export const saveShiftTemplate = (payload: {
  branchId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  graceMinutes?: number;
  isActive?: boolean;
}) => requestSchedule('POST', { action: 'SAVE_TEMPLATE', ...payload });

export const deleteShiftTemplate = (payload: { branchId: string; templateId: string }) =>
  requestSchedule('POST', { action: 'DELETE_TEMPLATE', ...payload });

export const saveShiftAssignments = (payload: { branchId: string; assignments: AssignmentInput[] }) =>
  requestSchedule('POST', { action: 'SAVE_ASSIGNMENTS', ...payload });

export const deleteShiftAssignment = (payload: { branchId: string; assignmentId: string }) =>
  requestSchedule('POST', { action: 'DELETE_ASSIGNMENT', ...payload });

export const requestShiftSwap = (payload: {
  branchId: string;
  assignmentId: string;
  targetAssignmentId: string;
  reason: string;
}) => requestSchedule('POST', {
  action: 'REQUEST_SWAP',
  branchId: payload.branchId,
  assignmentId: payload.assignmentId,
  templateId: payload.targetAssignmentId,
  reason: payload.reason,
});

export const reviewShiftSwap = (payload: {
  branchId: string;
  requestId: string;
  decision: 'APPROVED' | 'REJECTED';
  reviewNote?: string;
}) => requestSchedule('POST', { action: 'REVIEW_SWAP', ...payload });
