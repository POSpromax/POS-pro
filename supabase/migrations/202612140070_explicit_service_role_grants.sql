-- ============================================================================
-- Migration 202612140070 - hak akses eksplisit service_role untuk objek 067-069
--
-- Migrasi 067-069 membuat tabel baru. Bila migration dijalankan sebagai
-- `supabase_admin` (POSTGRES_USER pada Supabase self-hosted), default privilege
-- milik role `postgres` tidak otomatis berlaku, sehingga role `service_role`
-- (dipakai API server lewat SUPABASE_SECRET_KEY) bisa mendapat "table not found
-- in schema cache" atau "permission denied" walau tabelnya ada.
--
-- Migration ini memberi hak eksplisit dan memuat ulang schema cache PostgREST.
-- Aman dijalankan berulang kali.
-- ============================================================================

begin;

grant usage on schema public to service_role;

grant select, insert, update, delete on table
  public.branch_shift_templates,
  public.staff_shift_assignments,
  public.shift_swap_requests,
  public.attendance_locations,
  public.staff_attendance_locations,
  public.attendance_sessions
to service_role;

grant execute on function public.approve_shift_swap(uuid, text, uuid, text) to service_role;

commit;

-- Di luar transaksi: beri tahu PostgREST agar cache skema dimuat ulang.
notify pgrst, 'reload schema';
