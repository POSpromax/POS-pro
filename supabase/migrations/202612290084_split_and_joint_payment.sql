-- Pisah tagihan, bagi metode bayar, dan gabung pembayaran (29 Des 2026).
-- Jalankan SEBELUM deploy aplikasi; versi lama tetap jalan.
--
-- 1. payments: satu order boleh punya beberapa baris (tunai + QRIS). Pelunasan
--    ganda tetap dicegah oleh kunci baris order dan status PAID.
-- 2. settle_orders: melunasi 1..20 bill dengan 1..10 pembayaran, semua atau tidak sama sekali.
-- 3. split_order: memindah sebagian porsi ke bill baru tanpa mengirim ulang ke dapur.
-- 4. Meja tetap merah selama bill pisahannya belum lunas.
--
-- Tidak mengubah data lama. Aman diulang.

begin;

alter table public.payments drop constraint if exists payments_order_id_key;
alter table public.payments add column if not exists settlement_id uuid;

-- Bill pisahan menunggu di meja yang masih dipegang bill asalnya.
alter table public.orders add column if not exists split_table_id uuid references public.restaurant_tables(id) on delete set null;
create index if not exists orders_split_table_idx on public.orders (split_table_id) where split_table_id is not null;

alter table public.order_events drop constraint if exists order_events_event_type_check;
alter table public.order_events add constraint order_events_event_type_check check (event_type in (
  'STATUS_CHANGED', 'VOID_REQUESTED', 'VOID_APPROVED', 'VOID_REJECTED', 'REFUND_REQUESTED', 'REFUND_COMPLETED', 'BILL_SPLIT'
));

-- Catatan order berupa JSON; data lama yang bukan JSON tidak boleh menggagalkan pembayaran.
create or replace function public.order_notes_json(p_notes text)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_json jsonb;
begin
  v_json := coalesce(nullif(btrim(p_notes), ''), '{}')::jsonb;
  if jsonb_typeof(v_json) = 'object' then return v_json; end if;
  return jsonb_build_object('customerNotes', p_notes);
exception when others then
  return jsonb_build_object('customerNotes', p_notes);
end;
$$;

-- Melepas meja dari bill yang selesai. Bila masih ada bill pisahan yang belum
-- lunas, meja diserahkan ke bill itu dan tetap merah.
create or replace function public.release_order_table(
  p_table_id uuid,
  p_branch_id uuid,
  p_order_id uuid,
  p_allow_unowned boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next uuid;
begin
  perform 1 from public.restaurant_tables
  where id = p_table_id
    and branch_id = p_branch_id
    and (active_order_id = p_order_id or (active_order_id is null and p_allow_unowned))
  for update;
  if not found then return; end if;

  select id into v_next
  from public.orders
  where split_table_id = p_table_id
    and branch_id = p_branch_id
    and table_id is null
    and payment_status = 'UNPAID'
    and status <> 'CANCELLED'
    and id <> p_order_id
  order by created_at, id
  limit 1
  for update;

  update public.restaurant_tables
  set status = case when v_next is null then 'DISABLED' else 'OCCUPIED' end,
      self_order_enabled = case when v_next is null then false else self_order_enabled end,
      active_order_id = v_next,
      self_order_session_token_hash = null,
      self_order_session_expires_at = null,
      updated_at = now()
  where id = p_table_id;

  if v_next is not null then
    update public.orders
    set table_id = p_table_id, split_table_id = null
    where id = v_next;
  end if;
end;
$$;

create or replace function public.finalize_paid_order_table_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settled boolean := new.payment_status = 'PAID' or new.status = 'CANCELLED';
  v_was_settled boolean := false;
begin
  if tg_op = 'UPDATE' then
    v_was_settled := old.payment_status = 'PAID' or old.status = 'CANCELLED';

    -- Bill pindah meja (atau jadi TAKE_AWAY): meja lama selesai dipakai.
    if old.table_id is not null and old.table_id is distinct from new.table_id then
      perform public.release_order_table(old.table_id, old.branch_id, new.id, false);
    end if;
  end if;

  if new.table_id is null then
    return new;
  end if;

  if v_settled then
    -- Order lunas masih diperbarui dapur (COOKING -> COMPLETED). Pembaruan itu tidak
    -- boleh mematikan meja yang sudah diaktifkan lagi untuk tamu berikutnya, jadi
    -- meja tanpa bill hanya ditutup pada saat order BARU menjadi lunas/batal.
    perform public.release_order_table(new.table_id, new.branch_id, new.id, not v_was_settled);
  else
    update public.restaurant_tables
    set status = 'OCCUPIED',
        active_order_id = new.id,
        updated_at = now()
    where id = new.table_id
      and branch_id = new.branch_id
      and (active_order_id is null or active_order_id = new.id);
  end if;

  return new;
end;
$$;

-- p_orders : [{"id": uuid, "expected_total": bigint}]  urutan = urutan alokasi
-- p_tenders: [{"method": text, "amount": bigint, "paid": bigint}]
create or replace function public.settle_orders(
  p_branch_id uuid,
  p_shift_id uuid,
  p_request_id uuid,
  p_orders jsonb,
  p_tenders jsonb,
  p_cashier_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids      uuid[];
  v_order    record;
  v_input    record;
  v_tenders  jsonb := '[]'::jsonb;
  v_tender   jsonb;
  v_count    integer;
  v_paid     integer;
  v_total    bigint;
  v_sum      bigint := 0;
  v_index    integer := 0;
  v_left     bigint;
  v_need     bigint;
  v_take     bigint;
  v_change   bigint;
  v_rows     jsonb;
  v_method   text;
begin
  if p_branch_id is null or p_shift_id is null or p_request_id is null
     or jsonb_typeof(p_orders) is distinct from 'array' or jsonb_typeof(p_tenders) is distinct from 'array'
     or jsonb_array_length(p_orders) not between 1 and 20 or jsonb_array_length(p_tenders) not between 1 and 10 then
    raise exception 'SETTLE_INVALID';
  end if;

  select array_agg((value->>'id')::uuid order by ordinality) into v_ids
  from jsonb_array_elements(p_orders) with ordinality;
  if array_position(v_ids, null) is not null
     or (select count(distinct id) from unnest(v_ids) as t(id)) <> cardinality(v_ids) then
    raise exception 'SETTLE_INVALID';
  end if;

  -- Urutan kunci tetap, supaya dua tablet yang menggabung bill sama tidak saling kunci.
  perform 1 from public.orders where id = any(v_ids) and branch_id = p_branch_id order by id for update;

  select count(*), count(*) filter (where payment_status = 'PAID'), coalesce(sum(total_amount), 0)
  into v_count, v_paid, v_total
  from public.orders where id = any(v_ids) and branch_id = p_branch_id;
  if v_count <> cardinality(v_ids) then raise exception 'ORDER_NOT_FOUND'; end if;

  -- Jawaban pertama hilang di jaringan: percobaan ulang tidak menagih dua kali.
  if v_paid = v_count and exists (
    select 1 from public.payments where order_id = any(v_ids) and settlement_id = p_request_id
  ) then
    return jsonb_build_object('success', true, 'idempotent', true);
  end if;

  if exists (
    select 1 from public.orders where id = any(v_ids) and (payment_status <> 'UNPAID' or status = 'CANCELLED')
  ) or exists (
    select 1 from public.payments where order_id = any(v_ids) and status = 'PAID'
  ) then
    raise exception 'ORDER_LOCKED';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_orders) as x
    join public.orders o on o.id = (x->>'id')::uuid
    where (x->>'expected_total')::bigint is distinct from o.total_amount
  ) then
    raise exception 'ORDER_CHANGED';
  end if;

  if not exists (
    select 1 from public.cashier_shifts
    where id = p_shift_id and branch_id = p_branch_id and status in ('OPEN', 'HANDOVER')
  ) then
    raise exception 'SHIFT_CLOSED';
  end if;

  for v_tender in select value from jsonb_array_elements(p_tenders)
  loop
    if coalesce(v_tender->>'method', '') not in ('CASH', 'QRIS', 'DEBIT', 'TRANSFER')
       or coalesce((v_tender->>'amount')::bigint, 0) <= 0
       or coalesce((v_tender->>'paid')::bigint, 0) < (v_tender->>'amount')::bigint
       or (v_tender->>'method' <> 'CASH' and (v_tender->>'paid')::bigint <> (v_tender->>'amount')::bigint) then
      raise exception 'TENDER_INVALID';
    end if;
    v_sum := v_sum + (v_tender->>'amount')::bigint;
    v_tenders := v_tenders || v_tender;
  end loop;
  if v_sum <> v_total then raise exception 'TENDER_MISMATCH'; end if;

  v_left := (v_tenders->0->>'amount')::bigint;
  for v_input in select id, ordinality from unnest(v_ids) with ordinality as t(id, ordinality) order by ordinality
  loop
    select * into v_order from public.orders where id = v_input.id;
    v_need := v_order.total_amount;
    v_rows := '[]'::jsonb;

    while v_need > 0
    loop
      v_tender := v_tenders->v_index;
      v_take := least(v_need, v_left);
      v_need := v_need - v_take;
      v_left := v_left - v_take;
      -- Kembalian dicatat pada bagian terakhir dari uang itu.
      v_change := case when v_left = 0 then (v_tender->>'paid')::bigint - (v_tender->>'amount')::bigint else 0 end;
      v_rows := v_rows || jsonb_build_object('method', v_tender->>'method', 'amount', v_take, 'paid', v_take + v_change);

      insert into public.payments (
        order_id, branch_id, idempotency_key, settlement_id, method, status,
        amount, paid_amount, change_amount, processed_by, shift_id, paid_at
      )
      values (
        v_order.id, p_branch_id, gen_random_uuid(), p_request_id, v_tender->>'method', 'PAID',
        v_take, v_take + v_change, v_change, p_cashier_user_id, p_shift_id, now()
      );

      if v_left = 0 and v_index < jsonb_array_length(v_tenders) - 1 then
        v_index := v_index + 1;
        v_left := (v_tenders->v_index->>'amount')::bigint;
      end if;
    end loop;

    -- orders.payment_method hanya memuat satu nilai: pakai bagian terbesar.
    -- Rincian sebenarnya ada di payments dan disalin ke notes.payments.
    select value->>'method' into v_method
    from jsonb_array_elements(v_rows) with ordinality
    order by (value->>'amount')::bigint desc, ordinality
    limit 1;

    update public.orders
    set payment_status = 'PAID',
        payment_method = coalesce(v_method, 'CASH'),
        paid_amount = (select coalesce(sum((value->>'paid')::bigint), 0) from jsonb_array_elements(v_rows)),
        change_amount = (select coalesce(sum((value->>'paid')::bigint - (value->>'amount')::bigint), 0) from jsonb_array_elements(v_rows)),
        paid_shift_id = p_shift_id,
        notes = (public.order_notes_json(notes) || jsonb_build_object('payments', v_rows))::text,
        version = version + 1
    where id = v_order.id;

    perform public.deduct_order_inventory(v_order.id, p_branch_id);
    v_method := null;
  end loop;

  return jsonb_build_object('success', true, 'idempotent', false, 'total', v_total);
end;
$$;

-- p_items: [{"id": uuid, "quantity": integer}] porsi yang dipindah ke bill baru.
create or replace function public.split_order(
  p_order_id uuid,
  p_branch_id uuid,
  p_request_id uuid,
  p_order_number text,
  p_items jsonb,
  p_expected_item_ids uuid[],
  p_customer_name text default null,
  p_actor_user_id uuid default null,
  p_cashier_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order      public.orders%rowtype;
  v_item       record;
  v_new_id     uuid;
  v_day        date;
  v_number     integer;
  v_moved      bigint := 0;
  v_discount   bigint;
  v_tax        bigint;
  v_base       bigint;
begin
  if p_request_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'SPLIT_INVALID';
  end if;

  select * into v_order from public.orders
  where id = p_order_id and branch_id = p_branch_id
  for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;

  -- Ketukan ganda atau jawaban yang hilang: kembalikan bill yang sudah dibuat.
  select id into v_new_id from public.orders
  where tenant_id = v_order.tenant_id and client_request_id = p_request_id;
  if v_new_id is not null then return v_new_id; end if;

  if v_order.payment_status <> 'UNPAID' or v_order.status = 'CANCELLED' then raise exception 'ORDER_LOCKED'; end if;

  if (select coalesce(array_agg(id order by id), '{}') from public.order_items where order_id = p_order_id)
     is distinct from (select coalesce(array_agg(id order by id), '{}') from unnest(p_expected_item_ids) as t(id)) then
    raise exception 'ORDER_CHANGED';
  end if;

  if (select count(*) <> count(distinct value->>'id') from jsonb_array_elements(p_items))
     or exists (
       select 1 from jsonb_array_elements(p_items) as x
       left join public.order_items i on i.id = (x->>'id')::uuid and i.order_id = p_order_id
       where i.id is null or coalesce((x->>'quantity')::integer, 0) not between 1 and i.quantity
     )
     -- Bill asal tidak boleh kosong.
     or (select sum((value->>'quantity')::integer) from jsonb_array_elements(p_items))
        >= (select sum(quantity) from public.order_items where order_id = p_order_id) then
    raise exception 'SPLIT_INVALID';
  end if;

  -- Bill baru memakai jam masuk bill asal, jadi urutan dapur dan laporannya sama.
  v_day := (v_order.created_at at time zone 'Asia/Jakarta')::date;
  perform pg_advisory_xact_lock(hashtext(p_branch_id::text || '|' || v_day::text));
  select coalesce(max(daily_number), 0) + 1 into v_number
  from public.orders
  where branch_id = p_branch_id and (created_at at time zone 'Asia/Jakarta')::date = v_day;

  insert into public.orders (
    tenant_id, branch_id, table_id, split_table_id, cashier_user_id, client_request_id, order_number, daily_number,
    source, order_type, status, payment_status, customer_name, notes, shift_id, created_shift_id, cashier_name, created_at
  )
  values (
    v_order.tenant_id, p_branch_id, null, coalesce(v_order.table_id, v_order.split_table_id), p_actor_user_id, p_request_id,
    p_order_number, v_number, 'POS', v_order.order_type, 'NEW', 'UNPAID',
    coalesce(nullif(btrim(p_customer_name), ''), v_order.customer_name),
    v_order.notes, v_order.shift_id, v_order.created_shift_id, coalesce(p_cashier_name, v_order.cashier_name), v_order.created_at
  )
  returning id into v_new_id;

  -- Status dapur ikut pindah: porsi yang sudah dimasak tidak muncul lagi sebagai baru.
  for v_item in
    select i.*, (x->>'quantity')::integer as take
    from jsonb_array_elements(p_items) as x
    join public.order_items i on i.id = (x->>'id')::uuid
  loop
    v_moved := v_moved + v_item.unit_price * v_item.take;
    if v_item.take = v_item.quantity then
      update public.order_items set order_id = v_new_id where id = v_item.id;
    else
      update public.order_items
      set quantity = quantity - v_item.take, total_price = unit_price * (quantity - v_item.take)
      where id = v_item.id;
      insert into public.order_items (
        order_id, menu_item_id, item_name, quantity, unit_price, total_price, modifiers, notes, kitchen_status, created_at
      )
      values (
        v_new_id, v_item.menu_item_id, v_item.item_name, v_item.take, v_item.unit_price, v_item.unit_price * v_item.take,
        v_item.modifiers, v_item.notes, v_item.kitchen_status, v_item.created_at
      );
    end if;
  end loop;

  -- Diskon dan pajak dibagi sebanding; pembulatan tetap di bill asal, jadi
  -- jumlah kedua bill selalu sama dengan bill semula.
  v_discount := case when v_order.subtotal_amount > 0
    then least(v_moved, floor(v_order.discount_amount::numeric * v_moved / v_order.subtotal_amount)::bigint) else 0 end;
  v_base := v_order.subtotal_amount - v_order.discount_amount;
  v_tax := case when v_base > 0
    then least(v_order.tax_amount, floor(v_order.tax_amount::numeric * (v_moved - v_discount) / v_base)::bigint) else 0 end;

  update public.orders
  set subtotal_amount = v_moved,
      discount_amount = v_discount,
      tax_amount = v_tax,
      total_amount = v_moved - v_discount + v_tax,
      status = (
        select case
          when bool_and(coalesce(kitchen_status, 'PENDING') = 'DONE') then case when v_order.status = 'READY' then 'READY' else 'COMPLETED' end
          when bool_or(coalesce(kitchen_status, 'PENDING') <> 'PENDING') then 'COOKING'
          else 'NEW'
        end
        from public.order_items where order_id = v_new_id
      )
  where id = v_new_id;

  update public.orders
  set subtotal_amount = subtotal_amount - v_moved,
      discount_amount = discount_amount - v_discount,
      tax_amount = tax_amount - v_tax,
      total_amount = total_amount - (v_moved - v_discount + v_tax),
      -- Yang tersisa sudah matang semua: tiketnya tidak menggantung di dapur.
      status = case
        when status not in ('READY', 'COMPLETED')
             and not exists (select 1 from public.order_items where order_id = p_order_id and kitchen_status is distinct from 'DONE') then 'COMPLETED'
        else status
      end,
      version = version + 1
  where id = p_order_id;

  insert into public.order_events (tenant_id, branch_id, order_id, event_type, amount, actor_user_id, request_id, metadata)
  values (
    v_order.tenant_id, p_branch_id, p_order_id, 'BILL_SPLIT', v_moved - v_discount + v_tax, p_actor_user_id, p_request_id,
    jsonb_build_object('new_order_id', v_new_id, 'items', p_items, 'previous_total', v_order.total_amount)
  )
  on conflict (tenant_id, request_id) do nothing;

  return v_new_id;
end;
$$;

revoke all on function public.release_order_table(uuid, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.order_notes_json(text) from public, anon, authenticated;
revoke all on function public.settle_orders(uuid, uuid, uuid, jsonb, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.split_order(uuid, uuid, uuid, text, jsonb, uuid[], text, uuid, text) from public, anon, authenticated;
grant execute on function public.release_order_table(uuid, uuid, uuid, boolean) to service_role;
grant execute on function public.order_notes_json(text) to service_role;
grant execute on function public.settle_orders(uuid, uuid, uuid, jsonb, jsonb, uuid) to service_role;
grant execute on function public.split_order(uuid, uuid, uuid, text, jsonb, uuid[], text, uuid, text) to service_role;

notify pgrst, 'reload schema';

commit;
