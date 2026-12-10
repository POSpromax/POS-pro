-- Kredensial Open Platform PER CABANG (webhook secret & client secret), diisi
-- Owner dari halaman Settings tanpa perlu mengubah env server dan redeploy.
--
-- Sengaja tabel TERPISAH dari merchant_integrations: tabel itu punya policy
-- baca untuk anggota cabang, sedangkan rahasia tidak boleh pernah terbaca
-- klien. RLS aktif TANPA policy apa pun = hanya service_role (server) yang
-- bisa membaca/menulis. API tidak pernah mengembalikan nilai rahasia,
-- hanya 4 karakter terakhir sebagai petunjuk.
begin;

create table if not exists public.merchant_integration_secrets (
  branch_id uuid not null references public.branches(id) on delete cascade,
  platform text not null check (platform in ('GRABFOOD', 'SHOPEEFOOD', 'GOFOOD')),
  webhook_secret text,
  client_secret text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (branch_id, platform)
);

alter table public.merchant_integration_secrets enable row level security;
revoke all on public.merchant_integration_secrets from public, anon, authenticated;
grant all on public.merchant_integration_secrets to service_role;

commit;
