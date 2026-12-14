-- ============================================================================
-- Migration 202612140067 — jadwal per hari, shift pagi/siang, rolling cabang,
-- dan permintaan tukar shift.
--
-- Kebutuhan operasional:
-- 1. Jam kerja tidak lagi satu untuk semua hari: setiap karyawan punya
--    penugasan PER TANGGAL (`staff_shift_assignments`), sehingga Senin bisa
--    08-16 dan Selasa 12-20.
-- 2. Pada hari tertentu karyawan bisa masuk pagi ATAU siang: pilih template
--    shift cabang (PAGI/SIANG/SORE) atau isi jam manual per sel.
-- 3. Karyawan bisa rolling ke cabang lain: penugasan menyimpan `branch_id`,
--    jadi orang yang sama bisa dijadwalkan di cabang berbeda pada hari
--    berbeda (selama ia anggota aktif cabang tersebut di `branch_members`).
-- 4. Tukar shift antar-karyawan lewat sistem: `shift_swap_requests` +
--    RPC `approve_shift_swap` yang menukar pemilik dua penugasan secara
--    atomik dan menolak bila hari itu sudah ada absensi.
--
-- Jadwal mingguan lama (`staff_schedules`) tetap dipertahankan sebagai pola
-- cadangan; absensi mendahulukan penugasan bertanggal, lalu jatuh ke pola lama.
-- ============================================================================

begin;

-- 1. Master shift per cabang -------------------------------------------------
create table if not exists public.branch_shift_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 30),
  starts_at time not null,
  ends_at time not null,
  spans_midnight boolean not null default false,
  grace_minutes smallint not null default 0 check (grace_minutes between 0 and 180),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint branch_shift_templates_branch_tenant_fk
    foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade,
  constraint branch_shift_templates_unique unique (branch_id, name)
);

-- 2. Penugasan shift per tanggal --------------------------------------------
create table if not exists public.staff_shift_assignments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  work_date date not null,
  template_id uuid references public.branch_shift_templates(id) on delete set null,
  label text check (label is null or char_length(btrim(label)) <= 30),
  starts_at time not null,
  ends_at time not null,
  spans_midnight boolean not null default false,
  grace_minutes smallint not null default 0 check (grace_minutes between 0 and 180),
  status text not null default 'SCHEDULED'
    check (status in ('SCHEDULED', 'SWAPPED', 'OFF', 'CANCELLED')),
  note text check (note is null or char_length(note) <= 200),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint staff_shift_assignments_branch_tenant_fk
    foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade,
  constraint staff_shift_assignments_member_fk
    foreign key (branch_id, user_id) references public.branch_members(branch_id, user_id) on delete cascade,
  -- Satu penugasan per orang per cabang per hari. Rolling antar-cabang tetap
  -- boleh (branch_id berbeda), dan shift pagi/siang dipilih pada penugasan itu.
  constraint staff_shift_assignments_unique unique (branch_id, user_id, work_date)
);

create index if not exists staff_shift_assignments_user_date_idx
  on public.staff_shift_assignments (tenant_id, user_id, work_date);
create index if not exists staff_shift_assignments_branch_date_idx
  on public.staff_shift_assignments (branch_id, work_date);

-- 3. Permintaan tukar shift --------------------------------------------------
create table if not exists public.shift_swap_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  requester_user_id uuid not null references auth.users(id) on delete cascade,
  requester_assignment_id uuid not null references public.staff_shift_assignments(id) on delete cascade,
  target_assignment_id uuid not null references public.staff_shift_assignments(id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) between 5 and 240),
  status text not null default 'PENDING'
    check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 200),
  created_at timestamptz not null default now(),
  constraint shift_swap_requests_branch_tenant_fk
    foreign key (branch_id, tenant_id) references public.branches(id, tenant_id) on delete cascade,
  constraint shift_swap_requests_distinct check (requester_assignment_id <> target_assignment_id)
);

create unique index if not exists shift_swap_requests_one_pending_idx
  on public.shift_swap_requests (requester_assignment_id)
  where status = 'PENDING';
create index if not exists shift_swap_requests_branch_status_idx
  on public.shift_swap_requests (branch_id, status, created_at desc);

-- 4. Absensi menyimpan penugasan yang dipakai untuk menilai telat/lembur ----
alter table public.attendance_events
  add column if not exists assignment_id uuid
    references public.staff_shift_assignments(id) on delete set null;
create index if not exists attendance_events_assignment_idx
  on public.attendance_events (assignment_id);

-- 5. Template bawaan tiap cabang --------------------------------------------
insert into public.branch_shift_templates (tenant_id, branch_id, name, starts_at, ends_at, spans_midnight)
select b.tenant_id, b.id, shift.name, shift.starts_at::time, shift.ends_at::time, false
from public.branches b
cross join (
  values
    ('PAGI', '08:00', '16:00'),
    ('SIANG', '12:00', '20:00'),
    ('SORE', '16:00', '22:00')
) as shift(name, starts_at, ends_at)
where not exists (
  select 1 from public.branch_shift_templates t
  where t.branch_id = b.id and t.name = shift.name
);

-- 6. RLS & grant -------------------------------------------------------------
alter table public.branch_shift_templates enable row level security;
alter table public.staff_shift_assignments enable row level security;
alter table public.shift_swap_requests enable row level security;

revoke all on public.branch_shift_templates, public.staff_shift_assignments, public.shift_swap_requests
  from anon, authenticated;
grant select on public.branch_shift_templates, public.staff_shift_assignments, public.shift_swap_requests to authenticated;
grant insert, update, delete on public.branch_shift_templates, public.staff_shift_assignments to authenticated;
grant insert, update on public.shift_swap_requests to authenticated;

drop policy if exists shift_templates_read_branch on public.branch_shift_templates;
create policy shift_templates_read_branch on public.branch_shift_templates for select to authenticated
using (public.can_access_branch(branch_id));

drop policy if exists shift_templates_manage_branch on public.branch_shift_templates;
create policy shift_templates_manage_branch on public.branch_shift_templates for all to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]))
with check (
  tenant_id = (select public.current_tenant_id())
  and public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[])
);

drop policy if exists shift_assignments_read_authorized on public.staff_shift_assignments;
create policy shift_assignments_read_authorized on public.staff_shift_assignments for select to authenticated
using (
  user_id = (select auth.uid())
  or public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[])
);

drop policy if exists shift_assignments_manage_branch on public.staff_shift_assignments;
create policy shift_assignments_manage_branch on public.staff_shift_assignments for all to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]))
with check (
  tenant_id = (select public.current_tenant_id())
  and public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[])
);

drop policy if exists shift_swaps_read_branch on public.shift_swap_requests;
create policy shift_swaps_read_branch on public.shift_swap_requests for select to authenticated
using (public.can_access_branch(branch_id));

drop policy if exists shift_swaps_request_own on public.shift_swap_requests;
create policy shift_swaps_request_own on public.shift_swap_requests for insert to authenticated
with check (
  requester_user_id = (select auth.uid())
  and public.can_access_branch(branch_id)
  and exists (
    select 1 from public.staff_shift_assignments a
    where a.id = requester_assignment_id and a.user_id = (select auth.uid())
  )
);

drop policy if exists shift_swaps_review_management on public.shift_swap_requests;
create policy shift_swaps_review_management on public.shift_swap_requests for update to authenticated
using (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]))
with check (public.has_branch_role(branch_id, array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]));

-- 7. Trigger updated_at ------------------------------------------------------
drop trigger if exists branch_shift_templates_set_updated_at on public.branch_shift_templates;
create trigger branch_shift_templates_set_updated_at before update on public.branch_shift_templates
  for each row execute function public.set_updated_at();

drop trigger if exists staff_shift_assignments_set_updated_at on public.staff_shift_assignments;
create trigger staff_shift_assignments_set_updated_at before update on public.staff_shift_assignments
  for each row execute function public.set_updated_at();

-- 8. RPC tukar shift (atomik) -----------------------------------------------
create or replace function public.approve_shift_swap(
  p_request_id uuid,
  p_decision text,
  p_reviewer uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.shift_swap_requests%rowtype;
  v_requester public.staff_shift_assignments%rowtype;
  v_target public.staff_shift_assignments%rowtype;
  v_requester_user uuid;
begin
  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'SWAP_INVALID_DECISION';
  end if;

  select * into v_request
  from public.shift_swap_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'SWAP_NOT_FOUND';
  end if;
  if v_request.status <> 'PENDING' then
    raise exception 'SWAP_ALREADY_PROCESSED';
  end if;
  if not public.has_branch_role(
    v_request.branch_id,
    array['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN']::text[]
  ) then
    raise exception 'SWAP_NOT_AUTHORIZED';
  end if;
  if v_request.requester_user_id = p_reviewer then
    raise exception 'SWAP_SELF_REVIEW';
  end if;

  if p_decision = 'APPROVED' then
    select * into v_requester
    from public.staff_shift_assignments
    where id = v_request.requester_assignment_id
    for update;
    select * into v_target
    from public.staff_shift_assignments
    where id = v_request.target_assignment_id
    for update;

    if v_requester.id is null or v_target.id is null then
      raise exception 'SWAP_ASSIGNMENT_MISSING';
    end if;
    if v_requester.work_date <> v_target.work_date then
      raise exception 'SWAP_DATE_MISMATCH';
    end if;
    if exists (
      select 1 from public.attendance_events e
      where e.assignment_id in (v_requester.id, v_target.id)
        and e.event_type in ('CLOCK_IN', 'CLOCK_OUT')
    ) then
      raise exception 'SWAP_HAS_ATTENDANCE';
    end if;

    v_requester_user := v_requester.user_id;

    update public.staff_shift_assignments
      set user_id = v_target.user_id, status = 'SWAPPED', updated_at = now()
      where id = v_requester.id;
    update public.staff_shift_assignments
      set user_id = v_requester_user, status = 'SWAPPED', updated_at = now()
      where id = v_target.id;
  end if;

  update public.shift_swap_requests
    set status = p_decision,
        reviewed_by = p_reviewer,
        reviewed_at = now(),
        review_note = left(coalesce(p_note, ''), 200)
    where id = p_request_id;

  return jsonb_build_object('status', p_decision, 'requestId', p_request_id);
end;
$$;

revoke all on function public.approve_shift_swap(uuid, text, uuid, text) from public, anon;
grant execute on function public.approve_shift_swap(uuid, text, uuid, text) to authenticated, service_role;

commit;
