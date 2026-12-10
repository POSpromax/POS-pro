-- Tombol "Panggil Pelayan" di self-order: pelanggan meminta tambah pesanan,
-- bill, atau bantuan lain; kasir menerima notifikasi bunyi + suara meja.
-- Ditulis HANYA oleh server (service_role). Anggota cabang boleh membaca.
begin;

create table if not exists public.table_service_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  table_id uuid references public.restaurant_tables(id) on delete set null,
  table_number text not null,
  request_type text not null default 'CALL_WAITER'
    check (request_type in ('CALL_WAITER', 'ADD_ORDER', 'BILL', 'OTHER')),
  note text check (note is null or char_length(note) <= 200),
  status text not null default 'OPEN' check (status in ('OPEN', 'DONE')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid
);

create index if not exists table_service_requests_open_idx
  on public.table_service_requests (branch_id, status, created_at desc);

alter table public.table_service_requests enable row level security;

drop policy if exists table_service_requests_read_branch on public.table_service_requests;
create policy table_service_requests_read_branch on public.table_service_requests
  for select to authenticated
  using (exists (
    select 1 from public.branch_members bm
    where bm.user_id = (select auth.uid()) and bm.is_active and bm.branch_id = table_service_requests.branch_id
  ));

revoke insert, update, delete on public.table_service_requests from anon, authenticated;
grant all on public.table_service_requests to service_role;

commit;
