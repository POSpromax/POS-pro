-- ============================================================================
-- Migration 202612210078 - aturan disiplin, peringatan otomatis & evaluasi KPI
--
-- Menyimpan aturan evaluasi disiplin di branch_hr_config.discipline_rules dan
-- peringatan yang diterbitkan sistem di hr_discipline_warnings. Evaluasi
-- dihitung dari data absensi nyata (attendance_events + izin disetujui),
-- bukan input manual. Peringatan dapat dikonfirmasi karyawan, diselesaikan
-- manajemen, atau ditindaklanjuti (cabut akses / putus kerja).
-- ============================================================================

begin;

alter table public.branch_hr_config
  add column if not exists discipline_rules jsonb not null default
    '{"enabled":true,"autoWarn":true,"notifyEmployee":true,"requireAcknowledge":true,"rules":{"lateCount":{"enabled":true,"thresholds":[3,5,8]},"lateMinutes":{"enabled":false,"thresholds":[60,120,180]},"absentCount":{"enabled":true,"thresholds":[1,2,3]},"missingClockOut":{"enabled":true,"thresholds":[1,2,3]}},"levels":[{"level":1,"code":"SP1","label":"Peringatan 1","title":"Peringatan Disiplin Absensi","message":"Anda memiliki {violations} pada periode {periodLabel}. Mohon perbaiki kedisiplinan absensi Anda.","consequence":"Pembinaan oleh manajemen.","action":"NONE"},{"level":2,"code":"SP2","label":"Peringatan 2","title":"Peringatan Kedua Disiplin Absensi","message":"Peringatan kedua: {violations} pada periode {periodLabel}. Pelanggaran berulang dapat berujung pada pencabutan akses.","consequence":"Pembinaan lanjutan dan evaluasi kinerja.","action":"NONE"},{"level":3,"code":"SP3","label":"Peringatan Keras","title":"Peringatan Keras Disiplin Absensi","message":"Peringatan keras: Anda tidak disiplin absensi ({violations}) pada periode {periodLabel}. Jika terus berulang, akses Anda akan dihapus dan kerja sama akan diputus.","consequence":"Akses dapat dicabut dan kerja sama diputus.","action":"REVOKE_ACCESS"}]}'::jsonb;

comment on column public.branch_hr_config.discipline_rules is
  'Aturan evaluasi disiplin karyawan: ambang telat/alpha/lupa clock-out, level peringatan (SP1-SP3), pesan & aksi yang disarankan.';

create table if not exists public.hr_discipline_warnings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null,
  level smallint not null check (level between 1 and 3),
  code text not null default 'SP1',
  title text not null,
  message text not null default '',
  consequence text not null default '',
  metrics jsonb not null default '{}'::jsonb,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'REVOKED')),
  recommended_action text not null default 'NONE' check (recommended_action in ('NONE', 'REVOKE_ACCESS', 'TERMINATE')),
  issued_by uuid references auth.users(id) on delete set null,
  issued_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Satu peringatan per staff per periode per level (idempoten saat evaluasi ulang).
create unique index if not exists hr_discipline_warnings_unique_idx
  on public.hr_discipline_warnings (tenant_id, user_id, period, level);
create index if not exists hr_discipline_warnings_tenant_period_idx
  on public.hr_discipline_warnings (tenant_id, period, issued_at desc);
create index if not exists hr_discipline_warnings_user_idx
  on public.hr_discipline_warnings (user_id, issued_at desc);

alter table public.hr_discipline_warnings enable row level security;

drop policy if exists hr_discipline_warnings_select_own on public.hr_discipline_warnings;
create policy hr_discipline_warnings_select_own on public.hr_discipline_warnings
  for select to authenticated
  using (user_id = auth.uid());

revoke all on table public.hr_discipline_warnings from anon, authenticated;
grant select on table public.hr_discipline_warnings to authenticated;
grant select, insert, update, delete on table public.hr_discipline_warnings to service_role;

-- Jenis notifikasi baru untuk peringatan disiplin (kotak masuk & lonceng HR).
alter table public.hr_notifications drop constraint if exists hr_notifications_kind_check;
alter table public.hr_notifications add constraint hr_notifications_kind_check check (kind in (
  'LEAVE_REQUEST', 'KASBON_REQUEST', 'SWAP_REQUEST',
  'LEAVE_REVIEWED', 'KASBON_REVIEWED', 'SWAP_REVIEWED',
  'DISCIPLINE_WARNING'
));

commit;

notify pgrst, 'reload schema';
