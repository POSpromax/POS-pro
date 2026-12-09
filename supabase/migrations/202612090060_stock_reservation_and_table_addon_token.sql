-- ============================================================================
-- Migration 202612090060:
-- 1. Token sesi perangkat per meja untuk fitur "Tambah Pesanan" Self-Order
--    yang aman dari order iseng (terkunci ke browser/HP pemesan pertama dan
--    otomatis hangus saat tagihan PAID, CANCELLED, atau meja di-reset kasir).
-- 2. Validasi reservasi stok atomik pada checkout_self_order & append_self_order_items
--    agar stok order UNPAID langsung dikunci dan tidak terjadi overselling.
-- ============================================================================

begin;

-- 1. Kolom token sesi self-order pada restaurant_tables (hanya menyimpan SHA-256 hash)
alter table public.restaurant_tables
  add column if not exists self_order_session_token_hash text,
  add column if not exists self_order_session_expires_at timestamptz;

-- Pastikan hash token tidak pernah bocor lewat SELECT anonim langsung bila ada policy publik
comment on column public.restaurant_tables.self_order_session_token_hash is
  'SHA-256 hash dari token sesi browser pemesan pertama. Otomatis dihapus saat tagihan PAID/CANCELLED/reset meja.';

-- 2. Perbarui trigger finalize_paid_order_table_state agar token sesi meja
--    DIHANGUSKAN OTOMATIS begitu order PAID, CANCELLED, atau pindah meja.
create or replace function public.finalize_paid_order_table_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Order dine-in pindah meja A -> B (atau jadi TAKE_AWAY): lepas meja lama & hanguskan token.
  if tg_op = 'UPDATE'
     and old.table_id is not null
     and old.table_id is distinct from new.table_id then
    update public.restaurant_tables
    set status = case when self_order_enabled then 'READY' else 'DISABLED' end,
        active_order_id = null,
        self_order_session_token_hash = null,
        self_order_session_expires_at = null,
        updated_at = now()
    where id = old.table_id
      and branch_id = old.branch_id
      and (active_order_id is null or active_order_id = new.id);
  end if;

  if new.table_id is not null then
    if new.payment_status = 'PAID' or new.status = 'CANCELLED' then
      update public.restaurant_tables
      set status = case when self_order_enabled then 'READY' else 'DISABLED' end,
          active_order_id = null,
          self_order_session_token_hash = null,
          self_order_session_expires_at = null,
          updated_at = now()
      where id = new.table_id
        and branch_id = new.branch_id
        and (active_order_id is null or active_order_id = new.id);
    else
      update public.restaurant_tables
      set status = 'OCCUPIED',
          active_order_id = new.id,
          updated_at = now()
      where id = new.table_id
        and branch_id = new.branch_id
        and (active_order_id is null or active_order_id = new.id);
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.finalize_paid_order_table_state() from public, anon, authenticated;
grant execute on function public.finalize_paid_order_table_state() to service_role;

-- 3. Helper validasi atomik reservasi stok bahan baku & stok menu non-resep
--    Mengunci baris raw_materials / menu_items terkait (FOR UPDATE) agar dua
--    perangkat yang checkout bersamaan tidak pernah mengambil porsi terakhir dua kali.
create or replace function public.assert_sufficient_unpaid_reserved_stock(
  p_branch_id uuid,
  p_items jsonb,
  p_exclude_order_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_menu_check record;
  v_raw_check record;
  v_reserved numeric;
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    return;
  end if;

  -- A. Validasi menu tanpa resep (manual stock_count) dengan row lock
  for v_menu_check in
    with requested as (
      select
        nullif(item->>'menu_item_id', '')::uuid as menu_item_id,
        sum(greatest(1, coalesce((item->>'quantity')::integer, 1)))::integer as qty
      from jsonb_array_elements(p_items) as item
      where nullif(item->>'menu_item_id', '') is not null
      group by 1
    )
    select
      m.id,
      m.name,
      m.stock_count,
      r.qty as requested_qty
    from requested r
    join public.menu_items m on m.id = r.menu_item_id and m.branch_id = p_branch_id
    where m.stock_count is not null
      and not exists (
        select 1 from public.menu_item_ingredients ing
        where ing.menu_item_id = m.id and ing.raw_material_id is not null
      )
    order by m.id
    for update of m
  loop
    select coalesce(sum(oi.quantity), 0)
    into v_reserved
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.branch_id = p_branch_id
      and o.payment_status = 'UNPAID'
      and o.status <> 'CANCELLED'
      and (p_exclude_order_id is null or o.id <> p_exclude_order_id)
      and oi.menu_item_id = v_menu_check.id;

    if (v_menu_check.stock_count - v_reserved) < v_menu_check.requested_qty then
      raise exception 'INSUFFICIENT_RESERVED_STOCK:%', v_menu_check.name;
    end if;
  end loop;

  -- B. Validasi bahan baku resep dengan row lock berurutan (bebas deadlock)
  for v_raw_check in
    with requested_menus as (
      select
        nullif(item->>'menu_item_id', '')::uuid as menu_item_id,
        sum(greatest(1, coalesce((item->>'quantity')::integer, 1)))::numeric as qty
      from jsonb_array_elements(p_items) as item
      where nullif(item->>'menu_item_id', '') is not null
      group by 1
    ),
    needed_materials as (
      select
        ing.raw_material_id,
        sum(ing.amount_needed * rm.qty)::numeric as needed_qty
      from requested_menus rm
      join public.menu_item_ingredients ing on ing.menu_item_id = rm.menu_item_id
      where ing.raw_material_id is not null
      group by ing.raw_material_id
    )
    select
      mat.id,
      mat.name,
      mat.stock_quantity,
      nm.needed_qty
    from needed_materials nm
    join public.raw_materials mat on mat.id = nm.raw_material_id and mat.branch_id = p_branch_id
    order by mat.id
    for update of mat
  loop
    select coalesce(sum(ing.amount_needed * oi.quantity), 0)
    into v_reserved
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    join public.menu_item_ingredients ing on ing.menu_item_id = oi.menu_item_id
    where o.branch_id = p_branch_id
      and o.payment_status = 'UNPAID'
      and o.status <> 'CANCELLED'
      and (p_exclude_order_id is null or o.id <> p_exclude_order_id)
      and ing.raw_material_id = v_raw_check.id;

    if (v_raw_check.stock_quantity - v_reserved) < v_raw_check.needed_qty then
      raise exception 'INSUFFICIENT_RESERVED_STOCK:%', v_raw_check.name;
    end if;
  end loop;
end;
$$;

revoke all on function public.assert_sufficient_unpaid_reserved_stock(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.assert_sufficient_unpaid_reserved_stock(uuid, jsonb, uuid) to service_role;

-- 4. Perbarui checkout_self_order: kunci meja + cek reservasi stok + ikat hash token perangkat pertama
create or replace function public.checkout_self_order(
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
  v_client_request_id uuid := nullif(p_order->>'client_request_id', '')::uuid;
  v_token_hash text := nullif(p_order->>'table_session_token_hash', '');
  v_table_status text;
  v_self_order_enabled boolean;
  v_existing_order_id uuid;
  v_result jsonb;
  v_order_id uuid;
begin
  if v_branch_id is null or v_tenant_id is null or v_table_id is null or v_client_request_id is null then
    raise exception 'checkout_self_order: konteks outlet, meja, dan request wajib diisi';
  end if;

  select id into v_existing_order_id
  from public.orders
  where tenant_id = v_tenant_id
    and branch_id = v_branch_id
    and client_request_id = v_client_request_id;

  if v_existing_order_id is not null then
    return jsonb_build_object(
      'order_id', v_existing_order_id,
      'created', false,
      'payment_recorded', false
    );
  end if;

  select status, self_order_enabled
  into v_table_status, v_self_order_enabled
  from public.restaurant_tables
  where id = v_table_id
    and branch_id = v_branch_id
  for update;

  if not found or v_self_order_enabled is distinct from true or v_table_status <> 'READY' then
    raise exception 'SELF_ORDER_TABLE_UNAVAILABLE';
  end if;

  perform public.assert_sufficient_unpaid_reserved_stock(v_branch_id, p_items, null);

  v_result := public.checkout_order(p_order, p_items, null);
  v_order_id := nullif(v_result->>'order_id', '')::uuid;

  if v_order_id is null then
    raise exception 'checkout_self_order: order gagal dibuat';
  end if;

  update public.restaurant_tables
  set status = 'OCCUPIED',
      active_order_id = v_order_id,
      self_order_session_token_hash = v_token_hash,
      self_order_session_expires_at = case when v_token_hash is not null then now() + interval '4 hours' else null end,
      updated_at = now()
  where id = v_table_id
    and branch_id = v_branch_id;

  return v_result;
end;
$$;

revoke all on function public.checkout_self_order(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.checkout_self_order(jsonb, jsonb) to service_role;

-- 5. RPC append_self_order_items: Tambah Pesanan dari HP pemesan pertama ke bill
--    aktif yang sama TANPA menghapus status dapur (DONE/PREPARING) item sebelumnya.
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

  select *
  into v_order
  from public.orders
  where id = v_order_id
    and branch_id = v_branch_id
    and tenant_id = v_tenant_id
  for update;

  if not found or v_order.payment_status <> 'UNPAID' or v_order.status = 'CANCELLED' then
    raise exception 'SELF_ORDER_ALREADY_CLOSED';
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
  set self_order_session_expires_at = now() + interval '4 hours',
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

commit;
