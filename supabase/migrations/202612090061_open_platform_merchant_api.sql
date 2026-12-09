-- ============================================================================
-- Migration 202612090061: Open Platform Merchant API Readiness
-- Platform: GRABFOOD (GrabMerchant), SHOPEEFOOD (Shopee Partner), GOFOOD (GoBiz)
--
-- Menyediakan:
--  1. merchant_integrations   : konfigurasi outlet, mode auto-accept, sync stok & status KDS
--  2. merchant_menu_mappings  : pemetaan menu POS -> SKU eksternal & harga markup platform
--  3. merchant_webhook_events : inbox webhook idempoten + audit payload & status verifikasi HMAC
-- ============================================================================

begin;

create table if not exists public.merchant_integrations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  platform text not null check (platform in ('GRABFOOD', 'SHOPEEFOOD', 'GOFOOD')),
  external_store_id text,
  client_id text,
  is_enabled boolean not null default false,
  connection_status text not null default 'NOT_CONFIGURED'
    check (connection_status in ('NOT_CONFIGURED', 'SANDBOX_READY', 'CONNECTED', 'PAUSED', 'ERROR')),
  auto_accept_orders boolean not null default true,
  sync_stock_enabled boolean not null default true,
  sync_kitchen_ready boolean not null default true,
  store_online_status text not null default 'OPEN'
    check (store_online_status in ('OPEN', 'BUSY', 'CLOSED')),
  platform_fee_percent numeric(5,2) not null default 20.00
    check (platform_fee_percent >= 0 and platform_fee_percent <= 100),
  markup_percent numeric(5,2) not null default 0.00
    check (markup_percent >= 0 and markup_percent <= 200),
  last_webhook_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, platform)
);

create index if not exists merchant_integrations_lookup_idx
  on public.merchant_integrations (platform, external_store_id)
  where external_store_id is not null;

alter table public.merchant_integrations enable row level security;

drop policy if exists merchant_integrations_read_branch on public.merchant_integrations;
create policy merchant_integrations_read_branch on public.merchant_integrations
  for select to authenticated
  using (public.can_access_branch(branch_id));

revoke insert, update, delete on public.merchant_integrations from anon, authenticated;

-- 2. Pemetaan Menu POS ke SKU & Harga masing-masing platform
create table if not exists public.merchant_menu_mappings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  platform text not null check (platform in ('GRABFOOD', 'SHOPEEFOOD', 'GOFOOD')),
  menu_item_id uuid not null references public.menu_items(id) on delete cascade,
  external_item_id text not null,
  external_item_name text,
  platform_price bigint check (platform_price is null or platform_price >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, platform, external_item_id),
  unique (branch_id, platform, menu_item_id)
);

create index if not exists merchant_menu_mappings_branch_idx
  on public.merchant_menu_mappings (branch_id, platform);

alter table public.merchant_menu_mappings enable row level security;

drop policy if exists merchant_menu_mappings_read_branch on public.merchant_menu_mappings;
create policy merchant_menu_mappings_read_branch on public.merchant_menu_mappings
  for select to authenticated
  using (public.can_access_branch(branch_id));

revoke insert, update, delete on public.merchant_menu_mappings from anon, authenticated;

-- 3. Inbox Webhook Idempoten & Log Diagnostik
create table if not exists public.merchant_webhook_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete cascade,
  platform text not null check (platform in ('GRABFOOD', 'SHOPEEFOOD', 'GOFOOD')),
  idempotency_key text not null,
  event_type text not null,
  external_order_id text,
  order_id uuid references public.orders(id) on delete set null,
  signature_verified boolean not null default false,
  processing_status text not null default 'RECEIVED'
    check (processing_status in ('RECEIVED', 'PROCESSED', 'DUPLICATE', 'IGNORED', 'FAILED')),
  error_message text,
  raw_payload jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (platform, idempotency_key)
);

create index if not exists merchant_webhook_events_branch_idx
  on public.merchant_webhook_events (branch_id, received_at desc)
  where branch_id is not null;

alter table public.merchant_webhook_events enable row level security;

drop policy if exists merchant_webhook_events_read_branch on public.merchant_webhook_events;
create policy merchant_webhook_events_read_branch on public.merchant_webhook_events
  for select to authenticated
  using (branch_id is not null and public.can_access_branch(branch_id));

revoke insert, update, delete on public.merchant_webhook_events from anon, authenticated;

commit;
