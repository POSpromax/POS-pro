-- ============================================================================
-- Migration 202612140068 — titik absensi (multi-lokasi per cabang) + sesi
-- absensi lintas cabang (clock-in di cabang A, clock-out di cabang B).
--
-- Kebutuhan:
-- 1. Tiap cabang punya titik absennya sendiri (koordinat & radius berbeda).
--    Satu cabang boleh punya beberapa titik (pintu depan, dapur, gudang).
-- 2. Titik bisa dipetakan ke karyawan tertentu; tanpa pemetaan, semua titik
--    aktif cabang boleh dipakai.
-- 3. Karyawan yang rolling cabang bisa masuk di titik cabang A lalu keluar di
--    titik cabang B pada hari yang sama. Karena itu pasangan IN/OUT disimpan
--    di `attendance_sessions`, bukan dicocokkan per cabang.
--
-- Kompatibilitas: sebelum migration ini, absensi memakai satu titik global dari
-- `tenant_config.attendance_config`/`profile_overrides`. Migration ini menyalin
-- titik lama itu menjadi "Titik Utama" untuk tiap cabang yang koordinatnya valid.
-- Server tetap jatuh ke konfigurasi lama bila tabel baru belum ada.
-- ============================================================================

begin;

-- 1. Titik absensi per cabang -----------------------------------------------
create table if not exists public.attendance_locations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  label text not null check (char_length(btrim(label)) between 1 and 40),
  latitude numeric(9, 6) not null check (latitude between -90 and 90),
  longitude numeric(9, 6) not null check (longitude between -180 and 180),
  radius_meters integer not null default 50 check (radius_meters between 10 and 300),
  max_accuracy_meters integer not null default 80 check (max_accuracy_meters between 5 and 200),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint attendance_locations_branch_tenant_fk
    foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade,
  constraint attendance_locations_unique unique (branch_id, label)
);

create index if not exists attendance_locations_branch_active_idx
  on public.attendance_locations (branch_id) where is_active;

-- 2. Pemetaan karyawan ↔ titik (kosong = semua titik aktif cabang) -----------
create table if not exists public.staff_attendance_locations (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  location_id uuid not null references public.attendance_locations(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (branch_id, user_id, location_id),
  constraint staff_attendance_locations_branch_tenant_fk
    foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade,
  constraint staff_attendance_locations_member_fk
    foreign key (branch_id, user_id) references public.branch_members(branch_id, user_id) on delete cascade
);

-- 3. Sesi absensi lintas cabang ---------------------------------------------
create table if not exists public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  work_date date not null,
  clock_in_event_id uuid references public.attendance_events(id) on delete set null,
  clock_in_at timestamptz not null,
  branch_in uuid references public.branches(id) on delete set null,
  location_in uuid references public.attendance_locations(id) on delete set null,
  clock_out_event_id uuid references public.attendance_events(id) on delete set null,
  clock_out_at timestamptz,
  branch_out uuid references public.branches(id) on delete set null,
  location_out uuid references public.attendance_locations(id) on delete set null,
  status text not null default 'OPEN' check (status in ('OPEN', 'CLOSED', 'AUTO_CLOSED')),
  minutes_late integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Satu sesi terbuka per karyawan (lintas cabang), mencegah clock-in ganda.
create unique index if not exists attendance_sessions_one_open_idx
  on public.attendance_sessions (tenant_id, user_id)
  where status = 'OPEN';
create index if not exists attendance_sessions_user_date_idx
  on public.attendance_sessions (tenant_id, user_id, work_date desc);

alter table public.attendance_events
  add column if not exists location_id uuid references public.attendance_locations(id) on delete set null;
alter table public.attendance_events
  add column if not exists session_id uuid references public.attendance_sessions(id) on delete set null;

create index if not exists attendance_events_session_idx on public.attendance_events (session_id);

-- 4. Salin titik lama menjadi "Titik Utama" tiap cabang ----------------------
with branch_coordinates as (
  select
    b.tenant_id,
    b.id as branch_id,
    nullif(boc.profile_overrides->>'gpsLatitude', '')::numeric as override_lat,
    nullif(boc.profile_overrides->>'gpsLongitude', '')::numeric as override_lon,
    nullif(boc.profile_overrides->>'gpsRadiusMeters', '')::numeric as override_radius,
    nullif(boc.profile_overrides->>'maxGpsAccuracyMeters', '')::numeric as override_accuracy,
    nullif(tc.attendance_config->>'gpsLatitude', '')::numeric as tenant_lat,
    nullif(tc.attendance_config->>'gpsLongitude', '')::numeric as tenant_lon,
    nullif(tc.attendance_config->>'gpsRadiusMeters', '')::numeric as tenant_radius,
    nullif(tc.attendance_config->>'maxGpsAccuracyMeters', '')::numeric as tenant_accuracy
  from public.branches b
  left join public.branch_operational_config boc
    on boc.branch_id = b.id and boc.tenant_id = b.tenant_id
  left join public.tenant_config tc on tc.tenant_id = b.tenant_id
)
insert into public.attendance_locations
  (tenant_id, branch_id, label, latitude, longitude, radius_meters, max_accuracy_meters)
select
  tenant_id,
  branch_id,
  'Titik Utama',
  coalesce(override_lat, tenant_lat),
  coalesce(override_lon, tenant_lon),
  least(300, greatest(10, coalesce(round(coalesce(override_radius, tenant_radius, 50)), 50)::int)),
  least(200, greatest(5, coalesce(round(coalesce(override_accuracy, tenant_accuracy, 80)), 80)::int))
from branch_coordinates
where coalesce(override_lat, tenant_lat) is not null
  and coalesce(override_lon, tenant_lon) is not null
  and coalesce(override_lat, tenant_lat) between -90 and 90
  and coalesce(override_lon, tenant_lon) between -180 and 180
on conflict (branch_id, label) do nothing;

-- 5. RLS & akses -------------------------------------------------------------
alter table public.attendance_locations enable row level security;
alter table public.staff_attendance_locations enable row level security;
alter table public.attendance_sessions enable row level security;

revoke all on public.attendance_locations, public.staff_attendance_locations, public.attendance_sessions
  from anon, authenticated;
grant select on public.attendance_locations to authenticated;
grant select on public.staff_attendance_locations to authenticated;
grant select on public.attendance_sessions to authenticated;

drop policy if exists attendance_locations_read_branch on public.attendance_locations;
create policy attendance_locations_read_branch on public.attendance_locations for select to authenticated
using (public.can_access_branch(branch_id));

drop policy if exists attendance_locations_manage_branch on public.attendance_locations;
create policy attendance_locations_manage_branch on public.attendance_locations for all to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]))
with check (
  tenant_id = (select public.current_tenant_id())
  and public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[])
);

drop policy if exists staff_attendance_locations_read_branch on public.staff_attendance_locations;
create policy staff_attendance_locations_read_branch on public.staff_attendance_locations for select to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]) or user_id = (select auth.uid()));

drop policy if exists staff_attendance_locations_manage_branch on public.staff_attendance_locations;
create policy staff_attendance_locations_manage_branch on public.staff_attendance_locations for all to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]))
with check (
  tenant_id = (select public.current_tenant_id())
  and public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[])
);

drop policy if exists attendance_sessions_read_authorized on public.attendance_sessions;
create policy attendance_sessions_read_authorized on public.attendance_sessions for select to authenticated
using (user_id = (select auth.uid()) or public.can_access_branch(coalesce(branch_in, branch_out)));

-- 6. Trigger updated_at ------------------------------------------------------
drop trigger if exists attendance_locations_set_updated_at on public.attendance_locations;
create trigger attendance_locations_set_updated_at before update on public.attendance_locations
  for each row execute function public.set_updated_at();

drop trigger if exists attendance_sessions_set_updated_at on public.attendance_sessions;
create trigger attendance_sessions_set_updated_at before update on public.attendance_sessions
  for each row execute function public.set_updated_at();

commit;
