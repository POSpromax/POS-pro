-- Menyimpan ulang bill (kasir menambah item, atau langsung Bayar) menghapus dan
-- menulis ulang semua order_items sehingga status dapur kembali PENDING. Akibatnya
-- pesanan yang sudah dimasak muncul lagi di KDS dan ikut di tiket dapur. Sekarang
-- progres dapur dipertahankan per porsi. ID baris tetap baru: aplikasi memakainya
-- untuk membedakan edit kasir dari tambahan pelanggan.
--
-- Tidak mengubah data lama. Aman sebelum/sesudah deploy dan aman diulang.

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
    update public.orders
    set table_id         = v_table_id,
        order_type       = p_order->>'order_type',
        status           = coalesce(p_order->>'status', status),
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

    if not found then
      raise exception 'checkout_order: order % bukan milik outlet ini', v_order_id;
    end if;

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

  if v_table_id is not null then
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

commit;
