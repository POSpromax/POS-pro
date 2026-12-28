-- Hasil audit 28 Des 2026. Jalankan SEBELUM deploy aplikasi; versi lama tetap jalan.
--
-- 1. checkout_order: kasir tidak bisa menimpa tambahan pesanan tamu, bill yang
--    sudah lunas, atau status dapur; tambahan setelah tiket selesai masuk dapur.
-- 2. finalize_order_payment: menolak bila total berubah sejak dilihat kasir.
-- 3. set_kitchen_progress: status dapur per item/stasiun, atomik.
-- 4. void_order: tidak lagi melepas meja yang sudah dipakai tamu berikutnya.
-- 5. approve_shift_swap: persetujuan tukar shift selama ini selalu ditolak.
-- 6. Tabel uang hanya ditulis server; data KTP karyawan tidak terbaca semua staf.
--
-- Tidak mengubah data lama. Aman diulang.

begin;

create or replace function public.checkout_order(
  p_order jsonb,
  p_items jsonb,
  p_payment jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant_id         uuid := (p_order->>'tenant_id')::uuid;
  v_branch_id         uuid := (p_order->>'branch_id')::uuid;
  v_client_request_id uuid := (p_order->>'client_request_id')::uuid;
  v_table_id          uuid := nullif(p_order->>'table_id', '')::uuid;
  v_payment_status    text := coalesce(p_order->>'payment_status', 'UNPAID');
  v_order_id          uuid;
  v_is_new            boolean := false;
  v_payment_recorded  boolean := false;
  v_payment_amount    bigint;
  v_payment_paid      bigint;
  v_today             date;
  v_daily_number      integer;
  v_kitchen           jsonb;
  v_item              jsonb;
  v_key               text;
  v_status            text;
  v_left              integer;
  v_take              integer;
  v_existing          record;
begin
  if v_tenant_id is null or v_branch_id is null or v_client_request_id is null then
    raise exception 'checkout_order: tenant_id, branch_id, dan client_request_id wajib diisi';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'checkout_order: pesanan tanpa item';
  end if;

  -- Order yang sudah tersimpan dikirim ulang memakai orders.id (kasir menambah
  -- item lalu membayar). Order offline yang di-retry hanya punya
  -- client_request_id. Keduanya harus memakai baris yang sama, bukan bikin baru.
  v_order_id := nullif(p_order->>'order_id', '')::uuid;

  if v_order_id is null then
    select id into v_order_id
    from public.orders
    where tenant_id = v_tenant_id
      and client_request_id = v_client_request_id;
  end if;

  if v_order_id is null then
    -- Dua kasir menekan Simpan bersamaan tidak boleh dapat nomor antrean sama.
    -- Lock terlepas otomatis saat transaksi selesai.
    v_today := (now() at time zone 'Asia/Jakarta')::date;
    perform pg_advisory_xact_lock(hashtext(v_branch_id::text || '|' || v_today::text));

    select coalesce(max(daily_number), 0) + 1
    into v_daily_number
    from public.orders
    where branch_id = v_branch_id
      and (created_at at time zone 'Asia/Jakarta')::date = v_today;

    insert into public.orders (
      tenant_id, branch_id, table_id, cashier_user_id, client_request_id,
      order_number, daily_number, source, order_type, status, payment_status, customer_name,
      subtotal_amount, discount_amount, tax_amount, total_amount, notes,
      payment_method, paid_amount, change_amount, shift_id, cashier_name
    )
    values (
      v_tenant_id,
      v_branch_id,
      v_table_id,
      nullif(p_order->>'cashier_user_id', '')::uuid,
      v_client_request_id,
      p_order->>'order_number',
      v_daily_number,
      p_order->>'source',
      p_order->>'order_type',
      coalesce(p_order->>'status', 'NEW'),
      v_payment_status,
      p_order->>'customer_name',
      coalesce((p_order->>'subtotal_amount')::bigint, 0),
      coalesce((p_order->>'discount_amount')::bigint, 0),
      coalesce((p_order->>'tax_amount')::bigint, 0),
      coalesce((p_order->>'total_amount')::bigint, 0),
      p_order->>'notes',
      nullif(p_order->>'payment_method', ''),
      nullif(p_order->>'paid_amount', '')::bigint,
      nullif(p_order->>'change_amount', '')::bigint,
      nullif(p_order->>'shift_id', ''),
      nullif(p_order->>'cashier_name', '')
    )
    returning id into v_order_id;
    v_is_new := true;
  else
    select status, payment_status, source into v_existing
    from public.orders
    where id = v_order_id and branch_id = v_branch_id
    for update;

    if not found then
      raise exception 'checkout_order: order % bukan milik outlet ini', v_order_id;
    end if;

    if p_order->>'source' = 'POS' then
      -- Tablet lain bisa melunasi/membatalkan di antara pemeriksaan server dan baris ini.
      if v_existing.payment_status = 'PAID' or v_existing.status = 'CANCELLED' then
        raise exception 'ORDER_LOCKED';
      end if;
      -- Kasir hanya boleh menimpa isi yang memang sudah dilihatnya.
      if jsonb_typeof(p_order->'expected_item_ids') = 'array' and (
        select coalesce(array_agg(id::text order by id::text), '{}') from public.order_items where order_id = v_order_id
      ) is distinct from (
        select coalesce(array_agg(value order by value), '{}') from jsonb_array_elements_text(p_order->'expected_item_ids')
      ) then
        raise exception 'ORDER_CHANGED';
      end if;
    end if;

    update public.orders
    set table_id         = v_table_id,
        order_type       = p_order->>'order_type',
        status           = case
                             when p_order->>'source' = 'POS' and v_payment_status <> 'PAID' and status <> 'NEW' then status
                             else coalesce(p_order->>'status', status)
                           end,
        payment_status   = v_payment_status,
        customer_name    = p_order->>'customer_name',
        subtotal_amount  = coalesce((p_order->>'subtotal_amount')::bigint, 0),
        discount_amount  = coalesce((p_order->>'discount_amount')::bigint, 0),
        tax_amount       = coalesce((p_order->>'tax_amount')::bigint, 0),
        total_amount     = coalesce((p_order->>'total_amount')::bigint, 0),
        notes            = p_order->>'notes',
        payment_method   = coalesce(nullif(p_order->>'payment_method', ''), payment_method),
        paid_amount      = coalesce(nullif(p_order->>'paid_amount', '')::bigint, paid_amount),
        change_amount    = coalesce(nullif(p_order->>'change_amount', '')::bigint, change_amount),
        shift_id         = coalesce(nullif(p_order->>'shift_id', ''), shift_id),
        cashier_name     = coalesce(nullif(p_order->>'cashier_name', ''), cashier_name),
        version          = version + 1
    where id = v_order_id
      and branch_id = v_branch_id;

    -- Hapus dan baca progres dapur dalam satu pernyataan, supaya perubahan dari
    -- KDS tidak terselip di antaranya.
    with removed as (
      delete from public.order_items where order_id = v_order_id
      returning menu_item_id, item_name, modifiers, notes, kitchen_status, quantity
    ), progress as (
      select kitchen_status || '|' || jsonb_build_array(menu_item_id, item_name, coalesce(modifiers, '[]'::jsonb), nullif(notes, ''))::text as key,
             sum(quantity) as quantity
      from removed
      where kitchen_status in ('DONE', 'PREPARING')
      group by 1
    )
    select jsonb_object_agg(key, quantity) into v_kitchen from progress;
  end if;

  -- Porsi yang sudah dimasak tetap DONE/PREPARING; hanya porsi yang benar-benar
  -- baru masuk sebagai PENDING. Satu baris bisa terpecah, mis. 1 DONE + 1 PENDING.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_left := (v_item->>'quantity')::integer;
    v_key := jsonb_build_array(
      nullif(v_item->>'menu_item_id', '')::uuid,
      v_item->>'item_name',
      coalesce(v_item->'modifiers', '[]'::jsonb),
      nullif(v_item->>'notes', '')
    )::text;

    foreach v_status in array array['DONE', 'PREPARING', 'PENDING']
    loop
      v_take := case
        when v_status = 'PENDING' then v_left
        else least(v_left, coalesce((v_kitchen->>(v_status || '|' || v_key))::integer, 0))
      end;
      continue when v_take <= 0;

      insert into public.order_items (
        order_id, menu_item_id, item_name, quantity, unit_price, total_price, modifiers, notes, kitchen_status
      )
      values (
        v_order_id,
        nullif(v_item->>'menu_item_id', '')::uuid,
        v_item->>'item_name',
        v_take,
        (v_item->>'unit_price')::bigint,
        case
          when v_take = (v_item->>'quantity')::integer then (v_item->>'total_price')::bigint
          else (v_item->>'unit_price')::bigint * v_take
        end,
        coalesce(v_item->'modifiers', '[]'::jsonb),
        nullif(v_item->>'notes', ''),
        v_status
      );

      v_left := v_left - v_take;
      if v_status <> 'PENDING' then
        v_kitchen := jsonb_set(
          v_kitchen,
          array[v_status || '|' || v_key],
          to_jsonb((v_kitchen->>(v_status || '|' || v_key))::integer - v_take)
        );
      end if;
    end loop;
  end loop;

  -- Kasir menambah item setelah dapur selesai: buka lagi tiketnya. Porsi lama
  -- tetap DONE, jadi hanya tambahannya yang tampil di dapur.
  if not v_is_new and v_payment_status <> 'PAID' then
    update public.orders
    set status = case when source = 'POS' then 'NEW' else 'ACCEPTED' end
    where id = v_order_id
      and status in ('READY', 'COMPLETED')
      and exists (select 1 from public.order_items where order_id = v_order_id and kitchen_status <> 'DONE');
  end if;

  -- Kunci pembayaran adalah order_id, bukan id kiriman client: satu order tetap
  -- satu baris payments walau bill diedit dan dibayar ulang berkali-kali.
  if p_payment is not null and p_payment <> 'null'::jsonb and v_payment_status = 'PAID' then
    v_payment_amount := coalesce((p_payment->>'amount')::bigint, 0);
    v_payment_paid := nullif(p_payment->>'paid_amount', '')::bigint;

    if v_payment_paid is not null and v_payment_paid < v_payment_amount then
      v_payment_paid := null;
    end if;

    if v_payment_amount > 0 then
      insert into public.payments (
        order_id, branch_id, idempotency_key, method, status,
        amount, paid_amount, processed_by, paid_at
      )
      values (
        v_order_id,
        v_branch_id,
        v_order_id,
        p_payment->>'method',
        'PAID',
        v_payment_amount,
        v_payment_paid,
        nullif(p_payment->>'processed_by', '')::uuid,
        now()
      )
      on conflict (order_id, idempotency_key) do update
        set amount      = excluded.amount,
            paid_amount = excluded.paid_amount,
            method      = excluded.method,
            status      = 'PAID',
            paid_at     = now();

      v_payment_recorded := true;
    end if;
  end if;

  if v_table_id is not null and v_payment_status <> 'PAID' then
    update public.restaurant_tables
    set status = 'OCCUPIED'
    where id = v_table_id
      and branch_id = v_branch_id;
  end if;

  if v_payment_status = 'PAID' then
    perform public.deduct_order_inventory(v_order_id);
  end if;

  return jsonb_build_object(
    'order_id', v_order_id,
    'created', v_is_new,
    'payment_recorded', v_payment_recorded
  );
end;
$$;

revoke all on function public.checkout_order(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.checkout_order(jsonb, jsonb, jsonb) to service_role;

drop function if exists public.finalize_order_payment(uuid, uuid, text, bigint, uuid, uuid);

create or replace function public.finalize_order_payment(
  p_order_id uuid,
  p_branch_id uuid,
  p_payment_method text,
  p_paid_amount bigint,
  p_paid_shift_id uuid,
  p_cashier_user_id uuid default null,
  p_expected_total bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_existing_payment_id uuid;
  v_existing_paid_amount bigint;
  v_existing_change_amount bigint;
  v_change bigint;
begin
  if p_order_id is null or p_branch_id is null or p_paid_shift_id is null then
    return jsonb_build_object('success', false, 'error', 'Order, outlet, dan shift pembayaran wajib diisi');
  end if;

  if p_payment_method not in ('CASH', 'QRIS', 'DEBIT', 'TRANSFER') then
    return jsonb_build_object('success', false, 'error', 'Metode pembayaran tidak valid');
  end if;

  select *
  into v_order
  from public.orders
  where id = p_order_id
    and branch_id = p_branch_id
  for update;

  if v_order is null then
    return jsonb_build_object('success', false, 'error', 'Pesanan tidak ditemukan');
  end if;

  if v_order.status = 'CANCELLED' then
    return jsonb_build_object('success', false, 'error', 'Pesanan sudah dibatalkan');
  end if;

  select id, paid_amount, change_amount
  into v_existing_payment_id, v_existing_paid_amount, v_existing_change_amount
  from public.payments
  where order_id = p_order_id
    and branch_id = p_branch_id
  order by created_at
  limit 1
  for update;

  if v_order.payment_status = 'PAID' then
    return jsonb_build_object(
      'success', true,
      'idempotent', true,
      'message', 'Pesanan sudah dibayar sebelumnya',
      'payment_id', v_existing_payment_id,
      'paid_amount', coalesce(v_existing_paid_amount, v_order.paid_amount),
      'change_amount', coalesce(v_existing_change_amount, v_order.change_amount, 0)
    );
  end if;

  -- Total di layar kasir harus sama dengan yang dilunasi.
  if p_expected_total is not null and p_expected_total <> v_order.total_amount then
    return jsonb_build_object('success', false, 'error', 'ORDER_CHANGED');
  end if;

  if not exists (
    select 1
    from public.cashier_shifts shift
    where shift.id = p_paid_shift_id
      and shift.branch_id = p_branch_id
      and shift.status in ('OPEN', 'HANDOVER')
  ) then
    return jsonb_build_object('success', false, 'error', 'Shift pembayaran tidak aktif untuk outlet ini');
  end if;

  if p_payment_method = 'CASH' and p_paid_amount < v_order.total_amount then
    return jsonb_build_object('success', false, 'error', 'Jumlah uang tunai kurang');
  end if;

  v_change := greatest(p_paid_amount - v_order.total_amount, 0);

  update public.orders
  set payment_status = 'PAID',
      payment_method = p_payment_method,
      paid_amount = p_paid_amount,
      change_amount = v_change,
      paid_shift_id = p_paid_shift_id,
      updated_at = now()
  where id = p_order_id
    and branch_id = p_branch_id;

  if v_existing_payment_id is null then
    insert into public.payments (
      order_id,
      branch_id,
      idempotency_key,
      method,
      status,
      amount,
      paid_amount,
      change_amount,
      processed_by,
      shift_id,
      paid_at,
      created_at,
      updated_at
    )
    values (
      p_order_id,
      p_branch_id,
      p_order_id,
      p_payment_method,
      'PAID',
      v_order.total_amount,
      p_paid_amount,
      v_change,
      p_cashier_user_id,
      p_paid_shift_id,
      now(),
      now(),
      now()
    );
  else
    update public.payments
    set method = p_payment_method,
        status = 'PAID',
        amount = v_order.total_amount,
        paid_amount = p_paid_amount,
        change_amount = v_change,
        processed_by = coalesce(p_cashier_user_id, processed_by),
        shift_id = p_paid_shift_id,
        paid_at = now(),
        updated_at = now()
    where id = v_existing_payment_id;
  end if;

  perform public.deduct_order_inventory(p_order_id, p_branch_id);

  return jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'payment_status', 'PAID',
    'payment_method', p_payment_method,
    'total_amount', v_order.total_amount,
    'paid_amount', p_paid_amount,
    'change_amount', v_change
  );
exception when others then
  return jsonb_build_object('success', false, 'error', sqlerrm);
end;
$$;

revoke all on function public.finalize_order_payment(uuid, uuid, text, bigint, uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.finalize_order_payment(uuid, uuid, text, bigint, uuid, uuid, bigint) to service_role;

create or replace function public.set_kitchen_progress(
  p_order_id uuid,
  p_branch_id uuid,
  p_status text,
  p_item_ids uuid[] default null,
  p_shift_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order     record;
  v_remaining integer;
  v_status    text;
begin
  if p_status is null or p_status not in ('COOKING', 'READY', 'COMPLETED') then
    raise exception 'KITCHEN_INVALID_STATUS';
  end if;

  -- Kunci order dulu, urutan yang sama dengan checkout dan tambah pesanan tamu.
  select status, payment_status into v_order
  from public.orders
  where id = p_order_id and branch_id = p_branch_id
  for update;

  if not found then raise exception 'KITCHEN_NOT_FOUND'; end if;
  if v_order.status = 'CANCELLED' then raise exception 'KITCHEN_CANCELLED'; end if;
  if v_order.payment_status = 'PAID' and v_order.status = 'COMPLETED' then
    if p_status = 'COMPLETED' then
      return jsonb_build_object('status', 'COMPLETED', 'remaining', 0);
    end if;
    raise exception 'KITCHEN_FINAL';
  end if;
  if v_order.payment_status = 'PAID' and v_order.status = 'READY' and p_status = 'COOKING' then
    raise exception 'KITCHEN_FINAL';
  end if;

  -- Bill disimpan ulang kasir: baris yang dilihat koki sudah tidak ada.
  if p_item_ids is not null and not exists (
    select 1 from public.order_items where order_id = p_order_id and id = any(p_item_ids)
  ) then
    raise exception 'KITCHEN_ITEMS_CHANGED';
  end if;

  if p_status = 'COOKING' then
    -- Dari READY/COMPLETED berarti "Kembalikan": yang sudah DONE dimasak lagi.
    update public.order_items
    set kitchen_status = 'PREPARING'
    where order_id = p_order_id
      and (p_item_ids is null or id = any(p_item_ids))
      and (kitchen_status = 'PENDING' or (kitchen_status = 'DONE' and v_order.status in ('READY', 'COMPLETED')));
    v_status := 'COOKING';
  else
    update public.order_items
    set kitchen_status = 'DONE'
    where order_id = p_order_id
      and (p_item_ids is null or id = any(p_item_ids))
      and kitchen_status <> 'DONE';
    v_status := p_status;
  end if;

  select count(*) into v_remaining
  from public.order_items
  where order_id = p_order_id and kitchen_status <> 'DONE';

  -- Stasiun lain belum selesai, atau tamu baru menambah: order belum selesai.
  if v_status <> 'COOKING' and v_remaining > 0 then
    v_status := case when v_order.status in ('READY', 'COMPLETED') then 'COOKING' else v_order.status end;
  end if;

  update public.orders
  set status = v_status,
      completed_shift_id = case
        when v_status = 'COMPLETED' then coalesce(completed_shift_id, (
          select id from public.cashier_shifts where id = p_shift_id and branch_id = p_branch_id
        ))
        else completed_shift_id
      end
  where id = p_order_id;

  return jsonb_build_object('status', v_status, 'remaining', v_remaining);
end;
$$;

revoke all on function public.set_kitchen_progress(uuid, uuid, text, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.set_kitchen_progress(uuid, uuid, text, uuid[], uuid) to service_role;

create or replace function public.void_order(
  p_order_id uuid,
  p_branch_id uuid,
  p_reason text default null,
  p_actor_user_id uuid default null,
  p_request_id uuid default null,
  p_shift_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tenant_id      uuid;
  v_table_id       uuid;
  v_payment_status text;
  v_total          bigint;
  v_status         text;
  v_refunded       boolean := false;
  v_stock_restored boolean := false;
  v_shift_id       uuid := null;
begin
  select tenant_id, table_id, payment_status, total_amount, status
  into v_tenant_id, v_table_id, v_payment_status, v_total, v_status
  from public.orders
  where id = p_order_id
    and branch_id = p_branch_id
  for update;

  if v_tenant_id is null then
    raise exception 'void_order: order % tidak ditemukan di outlet ini', p_order_id;
  end if;

  -- Void ulang atas order yang sama tidak boleh menambah stok berkali-kali.
  if v_status = 'CANCELLED' then
    return jsonb_build_object('order_id', p_order_id, 'already_cancelled', true);
  end if;

  if p_shift_id is not null and exists (
    select 1 from public.cashier_shifts shift
    where shift.id = p_shift_id and shift.branch_id = p_branch_id
  ) then
    v_shift_id := p_shift_id;
  end if;

  v_stock_restored := public.restore_order_inventory(p_order_id);

  if v_payment_status = 'PAID' then
    update public.payments
    set status = 'REFUNDED'
    where order_id = p_order_id
      and status = 'PAID';
    v_refunded := true;
  end if;

  update public.orders
  set status         = 'CANCELLED',
      payment_status = case when v_payment_status = 'PAID' then 'REFUNDED' else v_payment_status end,
      completed_shift_id = coalesce(completed_shift_id, v_shift_id),
      version        = version + 1
  where id = p_order_id;

  -- Meja dilepas trigger orders_finalize_paid_table_state, yang memeriksa bahwa
  -- bill ini masih pemilik meja. Melepasnya di sini mengganggu tamu berikutnya.

  insert into public.order_events (
    tenant_id, branch_id, order_id, event_type, reason, amount, actor_user_id, request_id, metadata
  )
  values (
    v_tenant_id,
    p_branch_id,
    p_order_id,
    'VOID_APPROVED',
    nullif(p_reason, ''),
    v_total,
    p_actor_user_id,
    coalesce(p_request_id, gen_random_uuid()),
    jsonb_build_object(
      'previous_status', v_status,
      'previous_payment_status', v_payment_status,
      'refunded', v_refunded,
      'stock_restored', v_stock_restored,
      'void_shift_id', v_shift_id
    )
  )
  on conflict (tenant_id, request_id) do nothing;

  return jsonb_build_object(
    'order_id', p_order_id,
    'already_cancelled', false,
    'refunded', v_refunded,
    'stock_restored', v_stock_restored
  );
end;
$$;

revoke all on function public.void_order(uuid, uuid, text, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.void_order(uuid, uuid, text, uuid, uuid, uuid) to service_role;

create or replace function public.approve_shift_swap(
  p_request_id uuid,
  p_decision text,
  p_reviewer uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.shift_swap_requests%rowtype;
  v_requester public.staff_shift_assignments%rowtype;
  v_target public.staff_shift_assignments%rowtype;
  v_requester_user uuid;
begin
  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'SWAP_INVALID_DECISION';
  end if;

  select * into v_request
  from public.shift_swap_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'SWAP_NOT_FOUND';
  end if;
  if v_request.status <> 'PENDING' then
    raise exception 'SWAP_ALREADY_PROCESSED';
  end if;
  -- Server memanggil sebagai service_role (tanpa auth.uid()), jadi peran diperiksa
  -- pada peninjau yang dikirim server.
  if not exists (
    select 1 from public.branch_members member
    where member.user_id = p_reviewer
      and member.branch_id = v_request.branch_id
      and member.is_active
      and member.role in ('SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN')
  ) then
    raise exception 'SWAP_NOT_AUTHORIZED';
  end if;
  if v_request.requester_user_id = p_reviewer then
    raise exception 'SWAP_SELF_REVIEW';
  end if;

  if p_decision = 'APPROVED' then
    select * into v_requester
    from public.staff_shift_assignments
    where id = v_request.requester_assignment_id
    for update;
    select * into v_target
    from public.staff_shift_assignments
    where id = v_request.target_assignment_id
    for update;

    if v_requester.id is null or v_target.id is null then
      raise exception 'SWAP_ASSIGNMENT_MISSING';
    end if;
    if v_requester.work_date <> v_target.work_date then
      raise exception 'SWAP_DATE_MISMATCH';
    end if;
    if exists (
      select 1 from public.attendance_events e
      where e.assignment_id in (v_requester.id, v_target.id)
        and e.event_type in ('CLOCK_IN', 'CLOCK_OUT')
    ) then
      raise exception 'SWAP_HAS_ATTENDANCE';
    end if;

    v_requester_user := v_requester.user_id;

    update public.staff_shift_assignments
      set user_id = v_target.user_id, status = 'SWAPPED', updated_at = now()
      where id = v_requester.id;
    update public.staff_shift_assignments
      set user_id = v_requester_user, status = 'SWAPPED', updated_at = now()
      where id = v_target.id;
  end if;

  update public.shift_swap_requests
    set status = p_decision,
        reviewed_by = p_reviewer,
        reviewed_at = now(),
        review_note = left(coalesce(p_note, ''), 200)
    where id = p_request_id;

  return jsonb_build_object('status', p_decision, 'requestId', p_request_id);
end;
$$;

revoke all on function public.approve_shift_swap(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.approve_shift_swap(uuid, text, uuid, text) to service_role;

-- Aplikasi menulis tabel ini hanya lewat server (service_role). Hak baca tetap.
revoke insert, update, delete, truncate on public.orders, public.order_items, public.payments, public.cashier_shifts
  from anon, authenticated;

revoke all on public.user_profiles from anon, authenticated;
grant select (user_id, tenant_id, display_name, avatar_public_id, is_active) on public.user_profiles to authenticated;

notify pgrst, 'reload schema';

commit;
