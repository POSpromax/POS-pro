-- Migration 202612260080: satu clock-in = satu sesi absensi.
--
-- Server lama menutup otomatis sesi tepat di jam ke-12 lalu, saat karyawan
-- clock-out normal (shift 12-13 jam), membuat sesi KEDUA dari event clock-in
-- yang sama. Bukti 26-12-2026: 19 event clock-in punya dua sesi
-- (1 AUTO_CLOSED + 1 CLOSED).
--
-- Perbaikan data: sesi CLOSED (punya jam pulang) dipertahankan dan menerima
-- menit telat + jadwal dari kembarannya; kembaran AUTO_CLOSED tanpa jam pulang
-- disalin ke tabel arsip lalu dihapus. attendance_events TIDAK disentuh, jadi
-- riwayat absen dan dasar payroll tidak berubah.
--
-- Jalankan SETELAH aplikasi versi baru live: server lama masih bisa membuat
-- sesi kembar dan akan ditolak oleh index unik.

begin;

create table if not exists public.attendance_sessions_dedupe_archive (
  archived_at timestamptz not null default now(),
  session_id uuid primary key,
  kept_session_id uuid not null,
  payload jsonb not null
);
alter table public.attendance_sessions_dedupe_archive enable row level security;
revoke all on public.attendance_sessions_dedupe_archive from public, anon, authenticated;
grant select on public.attendance_sessions_dedupe_archive to service_role;

lock table public.attendance_sessions in share row exclusive mode;

create temporary table session_twins on commit drop as
select distinct on (dead.id) dead.id as dead_id, kept.id as kept_id
from public.attendance_sessions dead
join public.attendance_sessions kept
  on kept.clock_in_event_id = dead.clock_in_event_id
 and kept.tenant_id = dead.tenant_id
 and kept.user_id = dead.user_id
 and kept.id <> dead.id
where dead.status = 'AUTO_CLOSED'
  and dead.clock_out_at is null
  and kept.status = 'CLOSED'
  and kept.clock_out_at is not null
order by dead.id, kept.clock_out_at;

insert into public.attendance_sessions_dedupe_archive (session_id, kept_session_id, payload)
select dead.id, twin.kept_id, to_jsonb(dead)
from session_twins twin
join public.attendance_sessions dead on dead.id = twin.dead_id
on conflict (session_id) do nothing;

update public.attendance_sessions kept
set minutes_late = greatest(kept.minutes_late, dead.minutes_late),
    assignment_id = coalesce(kept.assignment_id, dead.assignment_id)
from session_twins twin
join public.attendance_sessions dead on dead.id = twin.dead_id
where kept.id = twin.kept_id;

update public.attendance_events event
set session_id = twin.kept_id
from session_twins twin
where event.session_id = twin.dead_id;

delete from public.attendance_sessions session
using session_twins twin
where session.id = twin.dead_id;

-- Gagal di sini (dan seluruh migrasi dibatalkan) bila masih ada kembaran dengan
-- pola lain: periksa manual, jangan dipaksa.
create unique index if not exists attendance_sessions_clock_in_event_key
  on public.attendance_sessions (clock_in_event_id)
  where clock_in_event_id is not null;

commit;
