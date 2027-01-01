import { resolveHrBranchId } from './hrHome';
import {
  classifyOpenSession, computeMinutesLate, isMissingSchema, localDateKey, SESSION_STALE_MS,
} from './attendanceSession';
import type { SupabaseClient } from '@supabase/supabase-js';
import { READ_AUTHORIZATION_CACHE_TTL_MS, resolveBranchActor, resolveTenantActor } from './requestAuthorization';

export interface MemberAttendancePoint {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  maxAccuracyMeters: number;
  branchId: string;
  branchName: string;
}

/**
 * Semua titik absen aktif di cabang tempat karyawan menjadi anggota aktif,
 * memperhatikan pembatasan titik per karyawan di tiap cabang. Dipakai agar
 * karyawan rolling bisa absen di titik mana pun tanpa memilih cabang dulu.
 */
// Selfie lama (s.d. 14-12-2026) ada di Cloudinary dengan ID berawalan "omnipos/";
// selfie baru ada di bucket storage VPS "media". Keduanya publik.
export function resolveSelfieUrl(publicId?: string | null): string | undefined {
  const id = String(publicId || '').trim();
  if (!id) return undefined;
  if (/^https?:\/\//i.test(id)) return id;
  if (id.startsWith('omnipos/')) {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME;
    return cloudName ? `https://res.cloudinary.com/${cloudName}/image/upload/${id}` : undefined;
  }
  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  return base ? `${base}/storage/v1/object/public/media/${id.split('/').map(encodeURIComponent).join('/')}` : undefined;
}

export async function loadMemberAttendancePoints(
  admin: SupabaseClient,
  userId: string,
  branchIds: string[],
): Promise<MemberAttendancePoint[]> {
  if (!branchIds.length) return [];
  const [locationResult, mappingResult, branchResult] = await Promise.all([
    admin.from('attendance_locations')
      .select('id,branch_id,label,latitude,longitude,radius_meters,max_accuracy_meters')
      .in('branch_id', branchIds)
      .eq('is_active', true),
    admin.from('staff_attendance_locations').select('branch_id,location_id').eq('user_id', userId).in('branch_id', branchIds),
    admin.from('branches').select('id,name,is_active').in('id', branchIds),
  ]);
  if (locationResult.error) return [];
  const activeBranches = new Map((branchResult.data || []).filter((row: any) => row.is_active).map((row: any) => [row.id, row.name]));
  const mappedByBranch = new Map<string, Set<string>>();
  for (const row of (mappingResult.data || []) as Array<{ branch_id: string; location_id: string }>) {
    if (!mappedByBranch.has(row.branch_id)) mappedByBranch.set(row.branch_id, new Set());
    mappedByBranch.get(row.branch_id)!.add(row.location_id);
  }
  return (locationResult.data || [])
    .filter((row: any) => activeBranches.has(row.branch_id))
    .filter((row: any) => {
      const mapped = mappedByBranch.get(row.branch_id);
      return !mapped || mapped.size === 0 || mapped.has(row.id);
    })
    .map((row: any) => ({
      id: row.id,
      label: row.label,
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      radiusMeters: Number(row.radius_meters),
      maxAccuracyMeters: Number(row.max_accuracy_meters),
      branchId: row.branch_id,
      branchName: String(activeBranches.get(row.branch_id) || ''),
    }));
}

/**
 * Pilih titik untuk sebuah absen: titik yang diminta (bila milik cabang
 * anggota), atau titik terdekat yang masuk radius. Mengembalikan null bila
 * tidak ada titik yang cocok — validasi jarak biasa yang akan menolak.
 */
export function pickAttendancePoint(
  points: MemberAttendancePoint[],
  latitude: number,
  longitude: number,
  accuracy: number,
  requestedId?: string,
): MemberAttendancePoint | null {
  if (requestedId) {
    const requested = points.find((point) => point.id === requestedId);
    if (requested) return requested;
  }
  let best: MemberAttendancePoint | null = null;
  let bestEffective = Number.POSITIVE_INFINITY;
  for (const point of points) {
    const distance = distanceMeters(point.latitude, point.longitude, latitude, longitude);
    const effective = Math.max(0, distance - Math.min(Math.max(0, accuracy), point.maxAccuracyMeters || 80));
    if (effective <= point.radiusMeters && effective < bestEffective) {
      best = point;
      bestEffective = effective;
    }
  }
  return best;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface AttendancePayload {
  branchId?: string;
  userId?: string;
  from?: string;
  to?: string;
  type?: 'CLOCK_IN' | 'CLOCK_OUT';
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  selfiePublicId?: string;
  verificationMethod?: 'PIN' | 'PIN_GPS' | 'PIN_GPS_SELFIE';
  requestId?: string;
  /** Titik absen yang dipilih karyawan (opsional; server memilih terdekat bila kosong). */
  locationId?: string;
  /** '1' = hanya minta konteks absensi (titik + sesi terbuka lintas cabang). */
  context?: string | boolean;
  /** 'ALL' = riwayat gabungan semua cabang (absensi dipantau satu, bukan per cabang). */
  scope?: string;
}

export interface AttendanceRequestResult {
  status: number;
  data: unknown;
}

const fail = (status: number, error: string): AttendanceRequestResult => ({ status, data: { error } });

const distanceMeters = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// PostgREST produksi membatasi 1000 baris per respons (PGRST_DB_MAX_ROWS), jadi
// `.limit(5000)` diam-diam terpotong dan data TERLAMA hilang. Ambil per halaman.
const EVENT_PAGE_SIZE = 1000;

export async function handleAttendanceRequest(
  method: string,
  payload: AttendancePayload,
  accessToken: string,
  admin: SupabaseClient,
): Promise<AttendanceRequestResult> {
  if (method !== 'POST' && method !== 'GET') return fail(405, 'Method not allowed');
  if (!accessToken) return fail(401, 'Sesi absensi tidak tersedia');
  if (!payload.branchId || !UUID_PATTERN.test(payload.branchId)) return fail(400, 'Outlet tidak valid');

  // Karyawan rolling: absen dicatat di cabang tempat titik GPS-nya berada,
  // bukan cabang yang kebetulan dipilih saat login (selama ia anggota cabang itu).
  if (method === 'POST' && Number.isFinite(Number(payload.latitude)) && Number.isFinite(Number(payload.longitude))) {
    const tenantActor = await resolveTenantActor(admin, accessToken, 0);
    if (tenantActor) {
      const memberBranchIds = tenantActor.memberships.filter((item) => item.is_active).map((item) => item.branch_id);
      const points = await loadMemberAttendancePoints(admin, tenantActor.userId, memberBranchIds);
      const picked = pickAttendancePoint(
        points,
        Number(payload.latitude),
        Number(payload.longitude),
        Number(payload.accuracyMeters) || 0,
        payload.locationId,
      );
      if (picked && picked.branchId !== payload.branchId) {
        payload = { ...payload, branchId: picked.branchId, locationId: picked.id };
      } else if (payload.locationId && !points.some((point) => point.id === payload.locationId)) {
        // Titik dari cabang yang bukan cabang anggota: abaikan, biarkan server memilih.
        payload = { ...payload, locationId: undefined };
      }
    }
  }

  const actor = await resolveBranchActor(
    admin,
    accessToken,
    payload.branchId,
    method === 'GET' ? READ_AUTHORIZATION_CACHE_TTL_MS : 0,
  );
  if (!actor) return fail(401, 'Sesi absensi telah berakhir');
  const { data: branch } = await admin
    .from('branches').select('tenant_id,name,timezone,is_active').eq('id', payload.branchId).maybeSingle();
  if (!branch?.is_active || actor.tenantId !== branch.tenant_id) {
    return fail(403, 'Akun tidak memiliki akses absensi di outlet ini');
  }
  const userId = actor.userId;
  const profile = { tenant_id: actor.tenantId, display_name: actor.displayName };
  const membership = { role: actor.role };

  if (method === 'GET') {
    // Konteks absensi: titik absen cabang + sesi yang masih terbuka (bisa dari
    // cabang lain) + jadwal hari ini. Dipakai layar absensi untuk memilih titik
    // dan mengetahui apakah aksi berikutnya CLOCK_IN atau CLOCK_OUT.
    if (String(payload.context || '') === '1') {
      const workDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: branch.timezone || 'Asia/Jakarta',
        year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      const [locationResult, mappingResult, sessionResult, assignmentResult] = await Promise.all([
        admin
          .from('attendance_locations')
          .select('id,label,latitude,longitude,radius_meters,max_accuracy_meters')
          .eq('branch_id', payload.branchId)
          .eq('is_active', true)
          .order('label', { ascending: true }),
        admin
          .from('staff_attendance_locations')
          .select('location_id')
          .eq('branch_id', payload.branchId)
          .eq('user_id', userId),
        admin
          .from('attendance_sessions')
          .select('id,clock_in_at,branch_in,location_in,status')
          .eq('tenant_id', profile.tenant_id)
          .eq('user_id', userId)
          .eq('status', 'OPEN')
          .order('clock_in_at', { ascending: false })
          .limit(1),
        admin
          .from('staff_shift_assignments')
          .select('id,label,starts_at,ends_at,status,branch_id')
          .eq('branch_id', payload.branchId)
          .eq('user_id', userId)
          .eq('work_date', workDate)
          .maybeSingle(),
      ]);
      // Gangguan baca sesi tidak boleh tampil sebagai "belum absen": layar akan
      // menawarkan aksi yang salah. Biarkan klien mencoba ulang.
      if (sessionResult.error && !isMissingSchema(sessionResult.error)) {
        return fail(503, 'Status absensi belum terbaca. Coba lagi sebentar.');
      }
      const mapped = new Set((mappingResult.data || []).map((row: any) => row.location_id));
      const locations = (locationResult.data || [])
        .filter((row: any) => mapped.size === 0 || mapped.has(row.id))
        .map((row: any) => ({
          id: row.id,
          label: row.label,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          radiusMeters: Number(row.radius_meters),
          maxAccuracyMeters: Number(row.max_accuracy_meters),
        }));

      // Rencana hari ini lintas cabang (karyawan bisa 3 lokasi) + sesi yang
      // sudah tercatat hari itu, agar layar absensi menampilkan timeline utuh.
      const workDateWeekday = new Date(`${workDate}T12:00:00Z`).getUTCDay();
      const [planResult, legacyPlanResult, daySessionsResult, rulesResult] = await Promise.all([
        admin
          .from('staff_shift_assignments')
          .select('id,branch_id,label,starts_at,ends_at,status')
          .eq('user_id', userId)
          .eq('work_date', workDate)
          .in('status', ['SCHEDULED', 'SWAPPED'])
          .order('starts_at', { ascending: true }),
        // Fallback jadwal absen dari pengaturan karyawan (staff_schedules mingguan:
        // shiftStart/shiftEnd/workDays) bila HR belum mengisi Jadwal Shift per tanggal.
        admin
          .from('staff_schedules')
          .select('id,branch_id,starts_at,ends_at')
          .eq('user_id', userId)
          .eq('weekday', workDateWeekday)
          .is('effective_date', null),
        admin
          .from('attendance_sessions')
          .select('id,clock_in_at,clock_out_at,branch_in,branch_out,location_in,location_out,status,minutes_late')
          .eq('tenant_id', profile.tenant_id)
          .eq('user_id', userId)
          .eq('work_date', workDate)
          .order('clock_in_at', { ascending: true }),
        admin.from('branch_hr_config').select('schedule_rules').eq('branch_id', await resolveHrBranchId(admin, profile.tenant_id, payload.branchId)).maybeSingle(),
      ]);
      const shiftLabelFor = (startsAt: string) => {
        const hour = Number(String(startsAt || '').split(':')[0]);
        return hour < 11 ? 'PAGI' : hour < 15 ? 'SIANG' : 'SORE';
      };
      const explicitPlans = planResult.data || [];
      // Jadwal mingguan biasanya disalin ke setiap cabang tempat staf menjadi
      // anggota; untuk konteks layar absen cabang ini, tampilkan satu rencana
      // (cabang aktif lebih diutamakan) agar tidak muncul duplikat.
      const legacyRowsAll = legacyPlanResult.data || [];
      const legacyPreferred = legacyRowsAll.filter((row: any) => row.branch_id === payload.branchId);
      const legacyRows = legacyPreferred.length ? legacyPreferred : legacyRowsAll;
      const legacyPlans = explicitPlans.length === 0
        ? legacyRows.map((row: any) => ({
            id: `legacy-${row.id}`,
            branch_id: row.branch_id,
            label: shiftLabelFor(row.starts_at),
            starts_at: String(row.starts_at).slice(0, 5),
            ends_at: String(row.ends_at).slice(0, 5),
            status: 'SCHEDULED',
          }))
        : [];
      const effectivePlans = explicitPlans.length ? explicitPlans : legacyPlans;
      const involvedBranchIds = [...new Set([
        ...effectivePlans.map((row: any) => row.branch_id),
        ...(daySessionsResult.data || []).flatMap((row: any) => [row.branch_in, row.branch_out]),
        sessionResult.data?.[0]?.branch_in,
      ].filter(Boolean))];
      const { data: involvedBranches } = involvedBranchIds.length
        ? await admin.from('branches').select('id,name').in('id', involvedBranchIds)
        : { data: [] as any[] };
      const branchNames = new Map<string, string>((involvedBranches || []).map((row: any) => [row.id, row.name]));

      let openSession: Record<string, unknown> | null = sessionResult.error ? null : (sessionResult.data?.[0] || null);
      if (openSession?.branch_in) {
        openSession = { ...openSession, branchName: branchNames.get(String(openSession.branch_in)) || null };
      }
      // Sesi yang lupa ditutup kemarin tidak boleh mengunci layar di "clock out":
      // laporkan terpisah agar aksi berikutnya langsung CLOCK_IN.
      let staleSession: Record<string, unknown> | null = null;
      if (openSession) {
        const state = classifyOpenSession(String(openSession.clock_in_at), branch.timezone || 'Asia/Jakarta');
        if (state === 'STALE') {
          staleSession = openSession;
          openSession = null;
        } else {
          openSession = { ...openSession, overdue: state === 'OVERDUE' };
        }
      }
      const dayPlans = effectivePlans.map((row: any) => ({
        id: row.id,
        branchId: row.branch_id,
        branchName: branchNames.get(row.branch_id) || null,
        label: row.label,
        startsAt: row.starts_at,
        endsAt: row.ends_at,
        status: row.status,
      }));
      // assignment untuk layar absensi: utamakan assignment per tanggal; jika
      // tidak ada, pakai jadwal dari pengaturan karyawan (legacy plan).
      const assignmentForToday = (assignmentResult.error ? null : assignmentResult.data)
        || effectivePlans.find((row: any) => row.branch_id === payload.branchId)
        || effectivePlans[0]
        || null;
      const todaySessions = (daySessionsResult.data || []).map((row: any) => ({
        id: row.id,
        clockInAt: row.clock_in_at,
        clockOutAt: row.clock_out_at,
        branchIn: row.branch_in,
        branchInName: branchNames.get(row.branch_in) || null,
        branchOut: row.branch_out,
        branchOutName: branchNames.get(row.branch_out) || null,
        status: row.status,
        minutesLate: row.minutes_late,
      }));
      const todayMinutes = todaySessions.reduce((total, session) => {
        // Sesi AUTO_CLOSED tanpa jam pulang tidak punya durasi yang bisa dipercaya.
        if (!session.clockOutAt && (session.status !== 'OPEN' || session.id === staleSession?.id)) return total;
        const endMs = session.clockOutAt ? new Date(session.clockOutAt).getTime() : Date.now();
        return total + Math.max(0, Math.round((endMs - new Date(session.clockInAt).getTime()) / 60_000));
      }, 0);
      return {
        status: 200,
        data: {
          context: {
            workDate,
            locations,
            memberLocations: await loadMemberAttendancePoints(
              admin,
              userId,
              ((await resolveTenantActor(admin, accessToken))?.memberships || [])
                .filter((item) => item.is_active)
                .map((item) => item.branch_id),
            ),
            locationsReady: !locationResult.error,
            sessionsReady: !sessionResult.error,
            openSession,
            staleSession,
            assignment: assignmentForToday,
            branchName: branch.name,
            dayPlans,
            todaySessions,
            todayMinutes,
            scheduleRules: rulesResult.error ? null : (rulesResult.data?.schedule_rules || null),
          },
        },
      };
    }
    const managementRoles = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'];
    const canViewBranch = managementRoles.includes(membership.role);
    const targetUserId = canViewBranch && payload.userId && UUID_PATTERN.test(payload.userId)
      ? payload.userId
      : canViewBranch ? undefined : userId;
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    // Absensi dipantau SATU untuk seluruh usaha: karyawan rolling bisa absen di
    // cabang mana pun. scope=ALL menggabungkan cabang yang boleh dilihat aktor:
    // owner = semua cabang tenant; manajemen = cabang yang ia kelola; staf = dirinya.
    const unified = String(payload.scope || '').toUpperCase() === 'ALL';
    let scopeBranchIds = [payload.branchId];
    if (unified) {
      const tenantActor = await resolveTenantActor(admin, accessToken);
      const memberships = (tenantActor?.memberships || []).filter((item) => item.is_active);
      const isOwner = memberships.some((item) => item.role === 'OWNER' || item.role === 'SUPER_OWNER');
      if (isOwner) {
        const { data: tenantBranches } = await admin.from('branches').select('id').eq('tenant_id', profile.tenant_id);
        scopeBranchIds = (tenantBranches || []).map((row: any) => row.id);
      } else if (canViewBranch) {
        scopeBranchIds = memberships.filter((item) => managementRoles.includes(item.role)).map((item) => item.branch_id);
      } else {
        scopeBranchIds = memberships.map((item) => item.branch_id);
      }
      if (!scopeBranchIds.includes(payload.branchId)) scopeBranchIds.push(payload.branchId);
    }
    const pageQuery = (offset: number, size: number) => {
      let query = admin
      .from('attendance_events')
      .select('id,user_id,branch_id,event_type,occurred_at,latitude,longitude,accuracy_meters,distance_meters,selfie_public_id,verification_method,schedule_id,assignment_id')
      .eq('tenant_id', profile.tenant_id)
      .in('branch_id', scopeBranchIds)
      .gte('occurred_at', payload.from || defaultFrom)
      .lte('occurred_at', payload.to || now.toISOString())
      .order('occurred_at', { ascending: false })
      .order('id', { ascending: false });
      if (targetUserId) query = query.eq('user_id', targetUserId);
      return query.range(offset, offset + size - 1);
    };
    // Matriks/Disiplin bulanan mengambil satu bulan penuh (from+to): 2000 baris
    // bisa terpotong untuk tim besar (mis. 40+ staf × 26 hari × 2 event) dan
    // baris TERLAMA hilang → alpha bulan awal salah. Beri ruang lebih untuk
    // rentang eksplisit; default 30 hari tetap 2000 agar egress terkendali.
    const explicitRange = Boolean(payload.from && payload.to);
    const maxRows = unified ? (explicitRange ? 5000 : 2000) : 500;
    const events: any[] = [];
    while (events.length < maxRows) {
      const size = Math.min(EVENT_PAGE_SIZE, maxRows - events.length);
      const { data: page, error: eventsError } = await pageQuery(events.length, size);
      if (eventsError) return fail(500, 'Riwayat presensi tidak dapat dimuat');
      events.push(...(page || []));
      if ((page || []).length < size) break;
    }

    const userIds = [...new Set((events || []).map((event) => event.user_id))];
    const [{ data: profiles }, { data: memberships }, { data: schedules }, { data: assignments }, { data: hrConfigs }, { data: scopeBranches }] = await Promise.all([
      userIds.length ? admin.from('user_profiles').select('user_id,display_name').in('user_id', userIds) : Promise.resolve({ data: [] }),
      userIds.length ? admin.from('branch_members').select('user_id,role,branch_id').in('branch_id', scopeBranchIds).in('user_id', userIds) : Promise.resolve({ data: [] }),
      admin.from('staff_schedules').select('id,starts_at,grace_minutes,spans_midnight').in('branch_id', scopeBranchIds),
      admin.from('staff_shift_assignments').select('id,starts_at,grace_minutes,spans_midnight').in('branch_id', scopeBranchIds),
      admin.from('branch_hr_config').select('branch_id,late_penalty_grace_minutes').eq('branch_id', await resolveHrBranchId(admin, profile.tenant_id, payload.branchId)),
      admin.from('branches').select('id,name,timezone').in('id', scopeBranchIds),
    ]);
    const names = new Map((profiles || []).map((item) => [item.user_id, item.display_name]));
    // Role harus berasal dari cabang tempat event terjadi. Menggunakan role
    // cabang dashboard dapat menyamarkan owner yang harus dikecualikan.
    const rolesByBranch = new Map<string, string>();
    for (const item of (memberships || []) as Array<{ user_id: string; role: string; branch_id: string }>) {
      rolesByBranch.set(`${item.user_id}:${item.branch_id}`, item.role);
    }
    const branchById = new Map((scopeBranches || []).map((row: any) => [row.id, row]));
    const tenantPolicyGrace = Number((hrConfigs || [])[0]?.late_penalty_grace_minutes || 0);
    const scheduleMap = new Map((schedules || []).map((item) => [item.id, item]));
    const assignmentMap = new Map((assignments || []).map((item) => [item.id, item]));
    // Toleransi telat = maksimum dari kebijakan HR outlet & toleransi jadwal.
    // IDENTIK dengan yang dipakai finalisasi payroll -> angka telat konsisten.
    const records = (events || []).map((event) => {
      const eventBranchId = (event as any).branch_id || payload.branchId;
      const eventBranch = branchById.get(eventBranchId) as { id: string; name: string; timezone?: string } | undefined;
      const eventTimeZone = eventBranch?.timezone || branch.timezone || 'Asia/Jakarta';
      const eventRole = rolesByBranch.get(`${event.user_id}:${eventBranchId}`)
        || rolesByBranch.get(`${event.user_id}:${payload.branchId}`)
        || 'KASIR';
      // Jadwal bertanggal (assignment) menang atas pola mingguan lama.
      const assignment = event.assignment_id ? assignmentMap.get(event.assignment_id) : undefined;
      const schedule = assignment || (event.schedule_id ? scheduleMap.get(event.schedule_id) : undefined);
      // Kebijakan HR satu per tenant (cabang HR) berlaku untuk semua cabang.
      const minutesLate = event.event_type === 'CLOCK_IN'
        ? computeMinutesLate(event.occurred_at, eventTimeZone, schedule, tenantPolicyGrace)
        : 0;
      return {
        id: event.id,
        staffId: event.user_id,
        staffName: names.get(event.user_id) || 'Staff',
        role: eventRole,
        type: event.event_type,
        timestamp: event.occurred_at,
        timeZone: eventTimeZone,
        location: eventBranch?.name || branch.name,
        branchId: eventBranchId,
        branchName: eventBranch?.name || branch.name,
        latitude: event.latitude,
        longitude: event.longitude,
        accuracyMeters: event.accuracy_meters,
        distanceMeters: event.distance_meters,
        photoPublicId: event.selfie_public_id,
        photoUrl: resolveSelfieUrl(event.selfie_public_id),
        verificationMethod: event.verification_method,
        gpsValidated: event.distance_meters !== null,
        selfieValidated: Boolean(event.selfie_public_id),
        scheduledStart: (assignment || schedule)?.starts_at?.slice(0, 5),
        minutesLate,
        status: minutesLate > 0 ? 'LATE' : 'ON_TIME',
      };
    }).filter((record) => record.role !== 'OWNER' && record.role !== 'SUPER_OWNER');
    return { status: 200, data: { records, scope: unified ? (canViewBranch ? 'ALL' : 'SELF') : (canViewBranch ? 'BRANCH' : 'SELF') } };
  }

  if (membership.role === 'OWNER' || membership.role === 'SUPER_OWNER') {
    return fail(403, 'Akun Owner mengelola operasional dan tidak menggunakan absensi staff.');
  }

  if (!payload.requestId || !UUID_PATTERN.test(payload.requestId)) return fail(400, 'Request ID tidak valid');
  if (payload.type !== 'CLOCK_IN' && payload.type !== 'CLOCK_OUT') return fail(400, 'Jenis absensi tidak valid');

  // Kirim ulang setelah respons hilang di jaringan: absen pertama SUDAH tersimpan.
  // Kembalikan hasil yang sama, bukan pesan gagal yang membuat staf absen dobel.
  const timeZone = branch.timezone || 'Asia/Jakarta';
  const readReplay = async (): Promise<AttendanceRequestResult | null> => {
    const { data: saved } = await admin
      .from('attendance_events')
      .select('id,user_id,branch_id,occurred_at,event_type,distance_meters,session_id,location_id')
      .eq('tenant_id', profile.tenant_id)
      .eq('request_id', payload.requestId!)
      .maybeSingle();
    if (!saved) return null;
    if (saved.user_id !== userId) return fail(409, 'Permintaan absensi ini sudah diproses');
    return {
      status: 200,
      data: {
        id: saved.id,
        timestamp: saved.occurred_at,
        type: saved.event_type,
        distanceMeters: saved.distance_meters,
        staffId: userId,
        staffName: profile.display_name,
        role: membership.role,
        timeZone,
        locationId: saved.location_id,
        sessionId: saved.session_id,
        replayed: true,
      },
    };
  };
  const replay = await readReplay();
  if (replay) return replay;

  const [{ data: tenantConfig }, { data: branchConfig }] = await Promise.all([
    admin
      .from('tenant_config')
      .select('attendance_config')
      .eq('tenant_id', profile.tenant_id)
      .maybeSingle(),
    admin
      .from('branch_operational_config')
      .select('profile_overrides')
      .eq('tenant_id', profile.tenant_id)
      .eq('branch_id', payload.branchId)
      .maybeSingle(),
  ]);
  const config = {
    ...((tenantConfig?.attendance_config || {}) as Record<string, unknown>),
    ...((branchConfig?.profile_overrides || {}) as Record<string, unknown>),
  };
  // Jika absensi outlet dinonaktifkan, blokir CLOCK_IN baru tetapi tetap izinkan
  // CLOCK_OUT agar karyawan yang sudah terlanjur masuk (sesi OPEN) tidak terjebak
  // gagal menutup shift. Validasi sesi OPEN tetap berjalan di bawah.
  if (config.isAttendanceEnabled === false && payload.type !== 'CLOCK_OUT') {
    return fail(403, 'Fitur absensi sedang dinonaktifkan oleh Owner. Aktifkan di Pengaturan → Karyawan & Shift.');
  }

  const requireGps = config.requireGpsActive === true;
  const requireSelfie = config.requireSelfiePhoto === true;
  if (requireSelfie && !payload.selfiePublicId) return fail(400, 'Bukti selfie wajib diunggah');

  // Aturan kerja multi-lokasi (bisa 3 tempat/hari) dari kebijakan HR outlet.
  const { data: hrRuleRow } = await admin
    .from('branch_hr_config')
    .select('schedule_rules,late_penalty_grace_minutes')
    .eq('branch_id', await resolveHrBranchId(admin, profile.tenant_id, payload.branchId))
    .maybeSingle();
  const rawRules = (hrRuleRow?.schedule_rules || {}) as Record<string, unknown>;
  const scheduleRules = {
    minGapMinutes: Math.min(240, Math.max(0, Math.round(Number(rawRules.minGapMinutes ?? 15)))),
    maxSessionsPerDay: Math.min(8, Math.max(1, Math.round(Number(rawRules.maxSessionsPerDay ?? 4)))),
    maxHoursPerDay: Math.min(24, Math.max(1, Math.round(Number(rawRules.maxHoursPerDay ?? 14)))),
  };
  const localWorkDate = localDateKey(Date.now(), timeZone);

  // Titik absensi per cabang (bisa lebih dari satu) + pemetaan karyawan→titik.
  // Jika tabel migrasi 068 belum ada, server otomatis kembali ke titik lama.
  const [{ data: locationRows, error: locationError }, { data: mappingRows }] = await Promise.all([
    admin
      .from('attendance_locations')
      .select('id,label,latitude,longitude,radius_meters,max_accuracy_meters')
      .eq('branch_id', payload.branchId)
      .eq('is_active', true)
      .order('label', { ascending: true }),
    admin
      .from('staff_attendance_locations')
      .select('location_id')
      .eq('branch_id', payload.branchId)
      .eq('user_id', userId),
  ]);
  // Hanya "tabel belum ada" yang boleh jatuh ke titik lama; gangguan sesaat harus
  // dicoba ulang, bukan dinilai memakai koordinat/radius yang berbeda.
  if (locationError && !isMissingSchema(locationError)) {
    return fail(503, 'Titik absen belum terbaca. Coba lagi sebentar.');
  }
  const locationsReady = !locationError;
  const mappedLocationIds = new Set((mappingRows || []).map((row: any) => row.location_id));
  const allowedLocations = (locationRows || []).filter((row: any) => (
    mappedLocationIds.size === 0 || mappedLocationIds.has(row.id)
  ));

  let distance: number | null = null;
  let chosenLocation: { id: string; label: string; latitude: number; longitude: number; radius_meters: number; max_accuracy_meters: number } | null = null;

  if (requireGps) {
    const latitude = Number(payload.latitude);
    const longitude = Number(payload.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      return fail(400, 'Koordinat GPS tidak lengkap');
    }
    // Akurasi buruk bukan alasan menolak; ia hanya memberi kelonggaran jarak
    // yang dibatasi maxAccuracy agar pembacaan +/-2 km tidak meloloskan absen.
    if (!Number.isFinite(payload.accuracyMeters)) {
      return fail(400, 'Akurasi GPS tidak terbaca. Aktifkan lokasi presisi lalu coba lagi.');
    }
    const accuracy = Math.max(0, Number(payload.accuracyMeters) || 0);

    if (locationsReady && allowedLocations.length) {
      const requested = payload.locationId
        ? allowedLocations.find((row: any) => row.id === payload.locationId) || null
        : null;
      if (payload.locationId && !requested) {
        return fail(400, 'Titik absen tidak tersedia untuk akun ini di cabang ini');
      }
      const candidates = requested ? [requested] : allowedLocations;
      let bestRow: any = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const row of candidates) {
        const candidateDistance = distanceMeters(Number(row.latitude), Number(row.longitude), latitude, longitude);
        if (candidateDistance < bestDistance) {
          bestDistance = candidateDistance;
          bestRow = row;
        }
      }
      chosenLocation = bestRow;
      distance = bestDistance;
      const slack = Math.min(accuracy, Number(bestRow.max_accuracy_meters || 80));
      const radius = Number(bestRow.radius_meters || 50);
      if (Math.max(0, bestDistance - slack) > radius) {
        return fail(403, `Lokasi berada ${Math.round(bestDistance)} m dari titik ${bestRow.label} (akurasi ±${Math.round(accuracy)} m, batas ${Math.round(radius)} m). Dekatkan ke titik absen lalu coba lagi.`);
      }
    } else {
      // Kompatibilitas: satu titik lama dari tenant/cabang config.
      const outletLat = Number(config.gpsLatitude);
      const outletLon = Number(config.gpsLongitude);
      const radius = Math.max(5, Number(config.gpsRadiusMeters || 50));
      const maxAccuracy = Math.max(5, Number(config.maxGpsAccuracyMeters || 80));
      if (!Number.isFinite(outletLat) || !Number.isFinite(outletLon) || Math.abs(outletLat) > 90 || Math.abs(outletLon) > 180) {
        return fail(400, 'Koordinat GPS outlet belum diatur');
      }
      distance = distanceMeters(outletLat, outletLon, latitude, longitude);
      const slack = Math.min(accuracy, maxAccuracy);
      if (Math.max(0, distance - slack) > radius) {
        return fail(403, `Lokasi berada ${Math.round(distance)} m dari outlet (akurasi ±${Math.round(accuracy)} m, batas ${Math.round(radius)} m). Dekatkan ke area outlet lalu coba lagi.`);
      }
    }
  } else if (payload.locationId && locationsReady) {
    chosenLocation = allowedLocations.find((row: any) => row.id === payload.locationId) || null;
  }

  // Sesi absensi TENANT-WIDE: clock-in di cabang A boleh ditutup di cabang B
  // (karyawan rolling). Satu sesi OPEN per karyawan.
  const { data: sessionRows, error: sessionError } = await admin
    .from('attendance_sessions')
    .select('id,clock_in_at,branch_in,status')
    .eq('tenant_id', profile.tenant_id)
    .eq('user_id', userId)
    .eq('status', 'OPEN')
    .order('clock_in_at', { ascending: false })
    .limit(1);
  if (sessionError && !isMissingSchema(sessionError)) {
    return fail(503, 'Status absensi belum terbaca. Coba lagi sebentar.');
  }
  const sessionsReady = !sessionError;
  let openSession: { id: string; clock_in_at: string; branch_in: string | null } | null =
    (sessionRows?.[0] as any) || null;

  if (sessionsReady) {
    if (openSession) {
      const state = classifyOpenSession(openSession.clock_in_at, timeZone);
      // Lupa clock-out kemarin tidak boleh mengunci absensi hari ini. OVERDUE
      // (>14 jam, sudah ganti hari) hanya ditutup bila staf memilih CLOCK_IN.
      if (state === 'STALE' || (state === 'OVERDUE' && payload.type === 'CLOCK_IN')) {
        const { error: autoCloseError } = await admin
          .from('attendance_sessions')
          .update({ status: 'AUTO_CLOSED', updated_at: new Date().toISOString() })
          .eq('id', openSession.id)
          .eq('status', 'OPEN');
        if (autoCloseError) return fail(503, 'Sesi absen sebelumnya belum bisa ditutup. Coba lagi sebentar.');
        openSession = null;
        if (payload.type === 'CLOCK_OUT') {
          return fail(409, 'Clock-in terakhir sudah lebih dari 18 jam, jadi tidak bisa ditutup sekarang. Lakukan clock-in untuk hari ini dan laporkan jam pulang kemarin ke manajer.');
        }
      }
    }

    if (payload.type === 'CLOCK_IN') {
      // Batas sesi/hari, jeda pindah lokasi, dan batas jam kerja dihitung dari
      // SEMUA sesi hari itu lintas cabang (karyawan bisa bekerja di 3 tempat).
      const { data: daySessions } = await admin
        .from('attendance_sessions')
        .select('clock_in_at,clock_out_at,branch_out,status')
        .eq('tenant_id', profile.tenant_id)
        .eq('user_id', userId)
        .eq('work_date', localWorkDate);
      const sessions = daySessions || [];
      if (sessions.length >= scheduleRules.maxSessionsPerDay) {
        return fail(409, `Batas ${scheduleRules.maxSessionsPerDay} sesi kerja per hari sudah tercapai. Hubungi manajer bila perlu sesi tambahan.`);
      }
      const lastClosed = sessions
        .filter((session: any) => session.clock_out_at)
        .sort((a: any, b: any) => new Date(b.clock_out_at).getTime() - new Date(a.clock_out_at).getTime())[0];
      if (lastClosed?.clock_out_at) {
        const gapMinutes = Math.floor((Date.now() - new Date(lastClosed.clock_out_at).getTime()) / 60_000);
        // Jeda hanya relevan saat pindah lokasi. Kembali clock-in di cabang yang
        // sama (mis. salah tekan clock-out) tidak boleh dikunci 15 menit.
        const branchChanged = Boolean(lastClosed.branch_out && lastClosed.branch_out !== payload.branchId);
        if (branchChanged && gapMinutes < scheduleRules.minGapMinutes) {
          return fail(409, `Baru ${gapMinutes} menit sejak clock-out di cabang lain. Jeda minimal ${scheduleRules.minGapMinutes} menit untuk pindah lokasi.`);
        }
      }
      const workedMinutes = sessions.reduce((total: number, session: any) => (
        session.clock_out_at
          ? total + Math.max(0, (new Date(session.clock_out_at).getTime() - new Date(session.clock_in_at).getTime()) / 60_000)
          : total
      ), 0);
      if (workedMinutes >= scheduleRules.maxHoursPerDay * 60) {
        return fail(409, `Batas ${scheduleRules.maxHoursPerDay} jam kerja per hari sudah tercapai (${(workedMinutes / 60).toFixed(1)} jam tercatat).`);
      }
    }
    if (payload.type === 'CLOCK_IN' && openSession) {
      return fail(409, 'Anda masih tercatat masuk dan belum clock-out. Lakukan clock-out dulu — boleh di cabang lain.');
    }
    if (payload.type === 'CLOCK_OUT' && !openSession) {
      // Kompatibilitas rollout: karyawan yang clock-in SEBELUM migrasi 068
      // belum punya sesi. Pulihkan sesi dari event CLOCK_IN terakhir (≤24 jam)
      // yang belum punya CLOCK_OUT, supaya ia tetap bisa pulang.
      const { data: recentIn } = await admin
        .from('attendance_events')
        .select('id,occurred_at,branch_id,location_id')
        .eq('tenant_id', profile.tenant_id)
        .eq('user_id', userId)
        .eq('event_type', 'CLOCK_IN')
        // Hanya event yang memang TIDAK punya sesi. Memulihkan event yang sesinya
        // sudah ditutup otomatis menghasilkan sesi ganda untuk satu clock-in.
        .is('session_id', null)
        .gte('occurred_at', new Date(Date.now() - SESSION_STALE_MS).toISOString())
        .order('occurred_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (recentIn?.occurred_at) {
        const { data: laterOut } = await admin
          .from('attendance_events')
          .select('id')
          .eq('user_id', userId)
          .eq('tenant_id', profile.tenant_id)
          .eq('event_type', 'CLOCK_OUT')
          .gt('occurred_at', recentIn.occurred_at)
          .limit(1)
          .maybeSingle();
        if (!laterOut) {
          const workDate = new Intl.DateTimeFormat('en-CA', {
            timeZone: branch.timezone || 'Asia/Jakarta',
            year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(new Date(recentIn.occurred_at));
          const { data: recovered } = await admin
            .from('attendance_sessions')
            .insert({
              tenant_id: profile.tenant_id,
              user_id: userId,
              work_date: workDate,
              clock_in_event_id: recentIn.id,
              clock_in_at: recentIn.occurred_at,
              branch_in: recentIn.branch_id,
              location_in: (recentIn as any).location_id || null,
              status: 'OPEN',
              minutes_late: 0,
            })
            .select('id,clock_in_at,branch_in,status')
            .single();
          if (recovered) {
            openSession = recovered as any;
            await admin.from('attendance_events').update({ session_id: recovered.id }).eq('id', recentIn.id);
          }
        }
      }
    }
    if (payload.type === 'CLOCK_OUT' && !openSession) {
      return fail(409, 'Belum ada clock-in yang bisa ditutup. Lakukan clock-in terlebih dahulu.');
    }
  } else {
    // Kompatibilitas sebelum migrasi 068: cocokkan IN/OUT per cabang seperti dulu.
    const { data: lastEvent } = await admin
      .from('attendance_events')
      .select('event_type,occurred_at')
      .eq('user_id', userId)
      .eq('branch_id', payload.branchId)
      .in('event_type', ['CLOCK_IN', 'CLOCK_OUT'])
      .order('occurred_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const lastEventAgeMs = lastEvent?.occurred_at
      ? Date.now() - new Date(lastEvent.occurred_at).getTime()
      : 0;
    const isStaleOpenClockIn = payload.type === 'CLOCK_IN'
      && lastEvent?.event_type === 'CLOCK_IN'
      && lastEventAgeMs > SESSION_STALE_MS;
    if (lastEvent?.event_type === payload.type && !isStaleOpenClockIn) {
      return fail(409, payload.type === 'CLOCK_IN' ? 'Anda sudah clock-in; lakukan clock-out berikutnya' : 'Anda sudah clock-out; lakukan clock-in berikutnya');
    }
  }

  // 1) Jadwal per tanggal menang: mendukung rolling cabang dan pilihan
  //    shift pagi/siang pada hari itu. (localWorkDate dihitung di atas.)
  const { data: assignment } = await admin
    .from('staff_shift_assignments')
    .select('id,starts_at,ends_at,grace_minutes,spans_midnight')
    .eq('user_id', userId)
    .eq('branch_id', payload.branchId)
    .eq('work_date', localWorkDate)
    .in('status', ['SCHEDULED', 'SWAPPED'])
    .maybeSingle();

  // 2) Cadangan: pola mingguan lama (staff_schedules).
  let schedule: { id: string; starts_at: string; ends_at: string; grace_minutes: number; spans_midnight?: boolean } | null = null;
  if (!assignment) {
    const weekdayName = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: branch.timezone || 'Asia/Jakarta' }).format(new Date());
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekdayName);
    const { data: legacySchedule } = await admin
      .from('staff_schedules')
      .select('id,starts_at,ends_at,grace_minutes,spans_midnight')
      .eq('user_id', userId)
      .eq('branch_id', payload.branchId)
      .eq('weekday', weekday)
      .eq('status', 'ACTIVE')
      .is('effective_date', null)
      .order('starts_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    schedule = legacySchedule || null;
  }

  const { data: inserted, error: insertError } = await admin.from('attendance_events').insert({
    tenant_id: profile.tenant_id,
    branch_id: payload.branchId,
    user_id: userId,
    schedule_id: schedule?.id || null,
    assignment_id: assignment?.id || null,
    location_id: chosenLocation?.id || null,
    session_id: openSession?.id || null,
    event_type: payload.type,
    latitude: payload.latitude ?? null,
    longitude: payload.longitude ?? null,
    accuracy_meters: payload.accuracyMeters ?? null,
    distance_meters: distance,
    selfie_public_id: payload.selfiePublicId || null,
    verification_method: payload.verificationMethod || 'PIN',
    actor_user_id: userId,
    request_id: payload.requestId,
  }).select('id,occurred_at,event_type,distance_meters').single();
  if (insertError) {
    if (insertError.code === '23505') return (await readReplay()) || fail(409, 'Permintaan absensi ini sudah diproses');
    return fail(500, 'Absensi tidak dapat disimpan');
  }

  // Satu sesi menghubungkan CLOCK_IN dan CLOCK_OUT walau beda cabang.
  // Event dan sesi ditulis terpisah; bila sesi gagal, event dibatalkan supaya
  // staf tidak melihat "berhasil" padahal sesinya tidak tercatat.
  const undoEvent = async () => {
    const { error } = await admin.from('attendance_events').delete().eq('id', inserted.id);
    if (error) console.error('[ATTENDANCE] event tanpa sesi gagal dibatalkan:', inserted.id, error.code);
  };
  let sessionId: string | null = openSession?.id || null;
  const minutesLate = payload.type === 'CLOCK_IN'
    ? computeMinutesLate(inserted.occurred_at, timeZone, assignment || schedule, Number(hrRuleRow?.late_penalty_grace_minutes || 0))
    : 0;
  if (sessionsReady) {
    if (payload.type === 'CLOCK_IN') {
      const { data: newSession, error: sessionInsertError } = await admin
        .from('attendance_sessions')
        .insert({
          tenant_id: profile.tenant_id,
          user_id: userId,
          work_date: localWorkDate,
          clock_in_event_id: inserted.id,
          clock_in_at: inserted.occurred_at,
          branch_in: payload.branchId,
          location_in: chosenLocation?.id || null,
          assignment_id: assignment?.id || null,
          status: 'OPEN',
          minutes_late: minutesLate,
        })
        .select('id')
        .single();
      if (sessionInsertError || !newSession?.id) {
        await undoEvent();
        return sessionInsertError?.code === '23505'
          ? fail(409, 'Anda sudah tercatat masuk dari perangkat lain.')
          : fail(503, 'Absensi belum tersimpan. Coba lagi sebentar.');
      }
      sessionId = newSession.id;
      await admin.from('attendance_events').update({ session_id: newSession.id }).eq('id', inserted.id);
    } else if (openSession) {
      const { data: closed, error: closeError } = await admin
        .from('attendance_sessions')
        .update({
          clock_out_event_id: inserted.id,
          clock_out_at: inserted.occurred_at,
          branch_out: payload.branchId,
          location_out: chosenLocation?.id || null,
          status: 'CLOSED',
          updated_at: new Date().toISOString(),
        })
        .eq('id', openSession.id)
        .eq('status', 'OPEN')
        .select('id');
      if (closeError || !closed?.length) {
        await undoEvent();
        return closeError
          ? fail(503, 'Clock-out belum tersimpan. Coba lagi sebentar.')
          : fail(409, 'Sesi ini sudah ditutup dari perangkat lain.');
      }
    }
  }

  return {
    status: 201,
    data: {
      id: inserted.id,
      timestamp: inserted.occurred_at,
      type: inserted.event_type,
      distanceMeters: inserted.distance_meters,
      staffId: userId,
      staffName: profile.display_name,
      role: membership.role,
      branchName: branch.name,
      timeZone,
      minutesLate,
      status: minutesLate > 0 ? 'LATE' : 'ON_TIME',
      locationId: chosenLocation?.id || null,
      locationName: chosenLocation?.label || null,
      sessionId,
      branchIn: openSession?.branch_in || (payload.type === 'CLOCK_IN' ? payload.branchId : null),
      crossBranch: Boolean(openSession?.branch_in && openSession.branch_in !== payload.branchId),
      scheduledStart: (assignment || schedule)?.starts_at?.slice(0, 5),
    },
  };
}
