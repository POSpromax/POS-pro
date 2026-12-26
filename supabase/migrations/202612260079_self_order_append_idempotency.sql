-- Migration 202612260079: Tambah Pesanan self-order aman diulang & bebas deadlock.
--
-- 1. Idempotensi (audit T3): retry jaringan dengan client_request_id yang sama
--    mengembalikan order yang sama, bukan menambah item & tagihan dua kali.
-- 2. Urutan lock (audit T4): order -> meja, sama dengan jalur pembayaran.
-- 3. Umur absolut token (audit T2): perpanjangan 4 jam per tambahan dibatasi
--    paling lama 8 jam sejak order dibuat.
--
-- Aman dijalankan sebelum maupun sesudah deploy aplikasi: signature RPC tetap,
-- dan server lama yang tidak mengirim client_request_id berperilaku seperti dulu.

begin;

create table if not exists public.self_order_append_requests (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_request_id uuid not null,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (tenant_id, client_request_id)
);
create index if not exists self_order_append_requests_order_idx
  on public.self_order_append_requests (order_id);

alter table public.self_order_append_requests enable row level security;
revoke all on public.self_order_append_requests from public, anon, authenticated;
grant select, insert, delete on public.self_order_append_requests to service_role;

create or replace function public.append_self_order_items(
  p_order jsonb,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch_id uuid := nullif(p_order->>'branch_id', '')::uuid;
  v_tenant_id uuid := nullif(p_order->>'tenant_id', '')::uuid;
  v_table_id uuid := nullif(p_order->>'table_id', '')::uuid;
  v_order_id uuid := nullif(p_order->>'order_id', '')::uuid;
  v_token_hash text := nullif(p_order->>'table_session_token_hash', '');
  v_client_request_id uuid := nullif(p_order->>'client_request_id', '')::uuid;
  v_added_subtotal bigint := coalesce((p_order->>'added_subtotal_amount')::bigint, 0);
  v_added_tax bigint := coalesce((p_order->>'added_tax_amount')::bigint, 0);
  v_added_total bigint := coalesce((p_order->>'added_total_amount')::bigint, 0);
  v_customer_note text := nullif(p_order->>'appended_customer_notes', '');
  v_table record;
  v_order record;
  v_notes jsonb;
begin
  if v_branch_id is null or v_tenant_id is null or v_table_id is null or v_order_id is null or v_token_hash is null then
    raise exception 'SELF_ORDER_SESSION_INVALID';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'append_self_order_items: pesanan tambahan tanpa item';
  end if;

  -- Kunci ORDER dulu baru MEJA: urutan yang sama dengan finalize_order_payment
  -- (order, lalu trigger pelepas meja saat commit) supaya tidak deadlock.
  select *
  into v_order
  from public.orders
  where id = v_order_id
    and branch_id = v_branch_id
    and tenant_id = v_tenant_id
  for update;

  -- Order sudah terkunci, jadi dua kiriman dengan kunci sama berjalan bergantian:
  -- yang kedua melihat baris di bawah dan TIDAK menambah item lagi.
  if v_client_request_id is not null and exists (
    select 1 from public.self_order_append_requests
    where tenant_id = v_tenant_id
      and client_request_id = v_client_request_id
      and order_id = v_order_id
  ) then
    return jsonb_build_object(
      'order_id', v_order_id,
      'created', false,
      'appended', false,
      'duplicate', true,
      'payment_recorded', false
    );
  end if;

  if not found or v_order.payment_status <> 'UNPAID' or v_order.status = 'CANCELLED' then
    raise exception 'SELF_ORDER_ALREADY_CLOSED';
  end if;

  select id, status, self_order_enabled, active_order_id, self_order_session_token_hash, self_order_session_expires_at
  into v_table
  from public.restaurant_tables
  where id = v_table_id
    and branch_id = v_branch_id
  for update;

  if not found
     or v_table.self_order_enabled is distinct from true
     or v_table.status <> 'OCCUPIED'
     or v_table.active_order_id is distinct from v_order_id
     or v_table.self_order_session_token_hash is null
     or v_table.self_order_session_token_hash <> v_token_hash
     or (v_table.self_order_session_expires_at is not null and v_table.self_order_session_expires_at <= now()) then
    raise exception 'SELF_ORDER_SESSION_INVALID';
  end if;

  -- Cek reservasi stok untuk item tambahan baru (item lama pada v_order_id tetap dihitung terpesan)
  perform public.assert_sufficient_unpaid_reserved_stock(v_branch_id, p_items, null);

  insert into public.order_items (
    order_id, menu_item_id, item_name, quantity, unit_price, total_price, modifiers, notes, kitchen_status
  )
  select
    v_order_id,
    nullif(item->>'menu_item_id', '')::uuid,
    item->>'item_name',
    (item->>'quantity')::integer,
    (item->>'unit_price')::bigint,
    (item->>'total_price')::bigint,
    coalesce(item->'modifiers', '[]'::jsonb),
    nullif(item->>'notes', ''),
    'PENDING'
  from jsonb_array_elements(p_items) as item;

  begin
    v_notes := case
      when v_order.notes is not null and left(trim(v_order.notes), 1) = '{' then v_order.notes::jsonb
      else '{}'::jsonb
    end;
  exception when others then
    v_notes := '{}'::jsonb;
  end;

  if v_customer_note is not null then
    v_notes := jsonb_set(
      v_notes,
      '{customerNotes}',
      to_jsonb(
         left(
           case
             when coalesce(v_notes->>'customerNotes', '') <> ''
               then (v_notes->>'customerNotes') || ' | +' || v_customer_note
             else v_customer_note
           end,
           500
         )
      ),
      true
    );
  end if;

  if v_client_request_id is not null then
    insert into public.self_order_append_requests (tenant_id, client_request_id, branch_id, order_id)
    values (v_tenant_id, v_client_request_id, v_branch_id, v_order_id);
  end if;

  -- Hidupkan kembali status order ke NEW agar Kitchen Monitor (KDS) membunyikan
  -- notifikasi & menampilkan item baru yang masih PENDING (item lama yang sudah
  -- DONE otomatis tersembunyi di KDS).
  update public.orders
  set subtotal_amount = coalesce(subtotal_amount, 0) + v_added_subtotal,
      tax_amount      = coalesce(tax_amount, 0) + v_added_tax,
      total_amount    = greatest(0, coalesce(total_amount, 0) + v_added_total),
      status          = 'NEW',
      notes           = v_notes::text,
      version         = coalesce(version, 1) + 1,
      updated_at      = now()
  where id = v_order_id
    and branch_id = v_branch_id;

  update public.restaurant_tables
  set self_order_session_expires_at = least(
        now() + interval '4 hours',
        v_order.created_at + interval '8 hours'
      ),
      updated_at = now()
  where id = v_table_id
    and branch_id = v_branch_id;

  return jsonb_build_object(
    'order_id', v_order_id,
    'created', false,
    'appended', true,
    'payment_recorded', false
  );
end;
$$;

revoke all on function public.append_self_order_items(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.append_self_order_items(jsonb, jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
