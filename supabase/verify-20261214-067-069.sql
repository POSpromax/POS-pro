-- ============================================================================
-- VERIFIKASI MIGRASI 067-069 (read-only, aman dijalankan berkali-kali)
-- Jalankan di SQL Editor Supabase Studio setelah bundle APPLY-20261214.
-- Semua baris harus "true" / jumlah objek sesuai.
-- ============================================================================

-- 1) Tabel & RPC harus ada
with objects as (
  select 'branch_shift_templates' as object, to_regclass('public.branch_shift_templates') is not null as exists
  union all select 'staff_shift_assignments', to_regclass('public.staff_shift_assignments') is not null
  union all select 'shift_swap_requests', to_regclass('public.shift_swap_requests') is not null
  union all select 'attendance_locations', to_regclass('public.attendance_locations') is not null
  union all select 'staff_attendance_locations', to_regclass('public.staff_attendance_locations') is not null
  union all select 'attendance_sessions', to_regclass('public.attendance_sessions') is not null
  union all select 'rpc approve_shift_swap', exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'approve_shift_swap'
  )
)
select * from objects order by object;

-- 2) Kolom baru harus ada
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'attendance_events' and column_name in ('assignment_id', 'location_id', 'session_id'))
    or (table_name = 'attendance_sessions' and column_name = 'assignment_id')
    or (table_name = 'branch_hr_config' and column_name = 'schedule_rules')
  )
order by table_name, column_name;

-- 3) Isi awal: template shift & titik absen harus terisi per cabang
select 'branch_shift_templates' as sumber, count(*) as jumlah from public.branch_shift_templates
union all
select 'attendance_locations', count(*) from public.attendance_locations;

-- 4) RLS harus aktif pada tabel baru
select relname, relrowsecurity
from pg_class
where oid in (
  'public.branch_shift_templates'::regclass,
  'public.staff_shift_assignments'::regclass,
  'public.shift_swap_requests'::regclass,
  'public.attendance_locations'::regclass,
  'public.staff_attendance_locations'::regclass,
  'public.attendance_sessions'::regclass
)
order by relname;

-- 5) Cek cepat kebijakan default aturan multi-lokasi
select branch_id, schedule_rules
from public.branch_hr_config
order by branch_id
limit 5;
