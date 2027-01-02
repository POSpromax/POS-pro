-- ============================================================================
-- Migration 202701020085 - Penalti custom (seragam, atribut, SOP), evaluasi
-- KPI Budaya Kerja (Kebersihan, Kerapihan, Hospitality, SOP) & Grade Disiplin
--
-- 1. branch_hr_config.penalty_catalog: daftar jenis penalti & nominal bawaan.
-- 2. hr_penalties: catatan penalti per karyawan per periode yang otomatis
--    ikut terhitung sebagai potongan saat finalisasi payroll.
-- 3. hr_performance_reviews: penilaian budaya kerja & skor gabungan KPI
--    dengan Grade Disiplin (A/B/C/D) yang dikirim ke notifikasi absen staf.
-- 4. hr_notifications: tambah jenis PENALTY_NOTICE & PERFORMANCE_REVIEW.
-- ============================================================================

begin;

alter table public.branch_hr_config
  add column if not exists penalty_catalog jsonb not null default
    '[{"code":"TIDAK_PAKAI_SERAGAM","label":"Tidak Pakai Seragam","defaultAmount":25000,"points":8},{"code":"TIDAK_BAWA_ATRIBUT","label":"Tidak Pakai Apron / Atribut","defaultAmount":15000,"points":5},{"code":"AREA_KOTOR","label":"Area Kerja Kotor / Tidak Rapih","defaultAmount":20000,"points":6},{"code":"HP_SAAT_KERJA","label":"Main HP saat Jam Kerja","defaultAmount":25000,"points":8},{"code":"PELANGGARAN_SOP","label":"Pelanggaran SOP Operasional","defaultAmount":50000,"points":12},{"code":"LAINNYA","label":"Penalti Lainnya","defaultAmount":0,"points":5}]'::jsonb;

comment on column public.branch_hr_config.penalty_catalog is
  'Katalog jenis penalti operasional (tidak pakai seragam, atribut, SOP, dll.) beserta nominal potongan & poin pengurang grade.';

create table if not exists public.hr_penalties (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null,
  occurred_date date not null default current_date,
  category text not null default 'TIDAK_PAKAI_SERAGAM',
  label text not null,
  amount numeric(14,2) not null default 0 check (amount >= 0),
  points smallint not null default 5 check (points between 0 and 50),
  notes text not null default '',
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'WAIVED')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists hr_penalties_tenant_period_idx
  on public.hr_penalties (tenant_id, period, occurred_date desc);
create index if not exists hr_penalties_user_idx
  on public.hr_penalties (user_id, period, occurred_date desc);

alter table public.hr_penalties enable row level security;

drop policy if exists hr_penalties_select_own on public.hr_penalties;
create policy hr_penalties_select_own on public.hr_penalties
  for select to authenticated
  using (user_id = auth.uid());

revoke all on table public.hr_penalties from anon, authenticated;
grant select on table public.hr_penalties to authenticated;
grant select, insert, update, delete on table public.hr_penalties to service_role;

create table if not exists public.hr_performance_reviews (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null,
  cleanliness_score smallint not null default 80 check (cleanliness_score between 0 and 100),
  neatness_score smallint not null default 80 check (neatness_score between 0 and 100),
  hospitality_score smallint not null default 80 check (hospitality_score between 0 and 100),
  sop_score smallint not null default 80 check (sop_score between 0 and 100),
  attendance_score smallint not null default 100 check (attendance_score between 0 and 100),
  penalty_points smallint not null default 0 check (penalty_points between 0 and 100),
  total_score smallint not null default 80 check (total_score between 0 and 100),
  discipline_grade text not null default 'B' check (discipline_grade in ('A', 'B', 'C', 'D')),
  notes text not null default '',
  evaluated_by uuid references auth.users(id) on delete set null,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists hr_performance_reviews_unique_idx
  on public.hr_performance_reviews (tenant_id, user_id, period);
create index if not exists hr_performance_reviews_tenant_period_idx
  on public.hr_performance_reviews (tenant_id, period, total_score desc);
create index if not exists hr_performance_reviews_user_idx
  on public.hr_performance_reviews (user_id, period desc);

alter table public.hr_performance_reviews enable row level security;

drop policy if exists hr_performance_reviews_select_own on public.hr_performance_reviews;
create policy hr_performance_reviews_select_own on public.hr_performance_reviews
  for select to authenticated
  using (user_id = auth.uid());

revoke all on table public.hr_performance_reviews from anon, authenticated;
grant select on table public.hr_performance_reviews to authenticated;
grant select, insert, update, delete on table public.hr_performance_reviews to service_role;

alter table public.hr_notifications drop constraint if exists hr_notifications_kind_check;
alter table public.hr_notifications add constraint hr_notifications_kind_check check (kind in (
  'LEAVE_REQUEST', 'KASBON_REQUEST', 'SWAP_REQUEST',
  'LEAVE_REVIEWED', 'KASBON_REVIEWED', 'SWAP_REVIEWED',
  'DISCIPLINE_WARNING', 'PENALTY_NOTICE', 'PERFORMANCE_REVIEW'
));

commit;

notify pgrst, 'reload schema';
