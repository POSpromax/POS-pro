-- 077 — Token perangkat untuk penerima notifikasi native di APK.
--
-- Notifikasi web hanya jalan selama WebView hidup; Android membekukannya saat
-- aplikasi di latar belakang. Layanan native di APK menanyakan kotak masuk
-- sendiri dengan token perangkat ini (bukan sesi Supabase, supaya rotasi
-- refresh token tidak saling bentrok dengan WebView).
--
-- Token disimpan sebagai hash SHA-256; hanya server (service role) yang membaca.

begin;

create table if not exists public.hr_notification_devices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null check (device_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  platform text not null default 'android' check (platform in ('android')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);

create index if not exists hr_notification_devices_user_active_idx
  on public.hr_notification_devices(user_id)
  where revoked_at is null;

alter table public.hr_notification_devices enable row level security;
revoke all on public.hr_notification_devices from anon, authenticated;
grant all on public.hr_notification_devices to service_role;

-- Polling memakai hr_notifications_recipient_idx (073) yang sudah ada.

commit;

-- Pembatalan:
--   drop table if exists public.hr_notification_devices;
