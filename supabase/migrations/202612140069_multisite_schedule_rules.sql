-- ============================================================================
-- Migration 202612140069 — aturan kerja multi-lokasi (3 tempat dalam sehari)
--
-- Konteks: sebagian karyawan bekerja di lebih dari satu outlet pada hari yang
-- sama (pagi di outlet 2, sore di outlet 1). Jadwal per tanggal sudah ada di
-- 067 dan sesi absensi lintas cabang di 068; migration ini menambah:
--   1. `branch_hr_config.schedule_rules` — jeda minimum antar-sesi, batas
--      jumlah sesi/hari, batas jam kerja/hari, dan izin lintas cabang.
--   2. `attendance_sessions.assignment_id` — sesi terhubung ke jadwal hari itu
--      sehingga telat/lembur dihitung dari shift yang benar.
--
-- Aturan tidak membatasi jumlah KARYAWAN lintas tenant; semua tetap dalam satu
-- tenant. Rolling antar-tenant berbeda butuh model keanggotaan lintas tenant
-- tersendiri dan belum dicakup di sini.
-- ============================================================================

begin;

alter table public.branch_hr_config
  add column if not exists schedule_rules jsonb not null default jsonb_build_object(
    'minGapMinutes', 15,
    'maxSessionsPerDay', 4,
    'maxHoursPerDay', 14,
    'crossBranchEnabled', true
  );

comment on column public.branch_hr_config.schedule_rules is
  'Aturan jadwal multi-lokasi: minGapMinutes (jeda antar sesi), maxSessionsPerDay, maxHoursPerDay, crossBranchEnabled.';

alter table public.attendance_sessions
  add column if not exists assignment_id uuid
    references public.staff_shift_assignments(id) on delete set null;

create index if not exists attendance_sessions_assignment_idx
  on public.attendance_sessions (assignment_id);

commit;
