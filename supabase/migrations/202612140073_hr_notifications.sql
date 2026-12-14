-- ============================================================================
-- Migration 202612140073 - kotak notifikasi HR
--
-- Pengajuan izin, kasbon, dan tukar shift membuat satu baris per penerima
-- (owner/manajer cabang). Keputusan persetujuan membuat baris untuk pemohon.
-- Klien membaca lewat realtime postgres_changes (RLS: hanya baris miliknya),
-- jadi aplikasi owner berbunyi seketika tanpa polling.
--
-- Nomor 073 dipakai agar tidak bertabrakan dengan blok 071-072 yang sudah
-- dipesan di docs/AUDIT-TOTAL-2026-12-14.md. Aman dijalankan berulang kali.
-- ============================================================================

begin;

create table if not exists public.hr_notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete cascade,
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in (
    'LEAVE_REQUEST', 'KASBON_REQUEST', 'SWAP_REQUEST',
    'LEAVE_REVIEWED', 'KASBON_REVIEWED', 'SWAP_REVIEWED'
  )),
  title text not null,
  body text not null default '',
  ref_table text,
  ref_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists hr_notifications_recipient_idx
  on public.hr_notifications (recipient_user_id, created_at desc);
create index if not exists hr_notifications_unread_idx
  on public.hr_notifications (recipient_user_id)
  where read_at is null;

alter table public.hr_notifications enable row level security;

drop policy if exists hr_notifications_select_own on public.hr_notifications;
create policy hr_notifications_select_own on public.hr_notifications
  for select to authenticated
  using (recipient_user_id = auth.uid());

-- Penulisan hanya lewat server (service_role). Menandai dibaca juga lewat server
-- agar kolom lain tidak bisa diubah klien.
grant select on table public.hr_notifications to authenticated;
grant select, insert, update, delete on table public.hr_notifications to service_role;

-- Realtime: klien berlangganan INSERT baris miliknya.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'hr_notifications'
     ) then
    execute 'alter publication supabase_realtime add table public.hr_notifications';
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
