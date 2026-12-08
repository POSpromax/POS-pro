-- P0: meja terkunci OCCUPIED selamanya setelah tagihan lunas.
--
-- Gejala: kasir menerima pembayaran (payment_status = 'PAID') tetapi KDS tidak
-- pernah menekan COMPLETED. finalize_paid_order_table_state() hanya melepas
-- meja saat (PAID *dan* COMPLETED) atau CANCELLED, sehingga meja tetap
-- OCCUPIED + active_order_id terisi. Tidak ada jalan keluar:
--   * guard_paid_order_status_progress (202608200047) memang mengizinkan maju
--     ke COMPLETED, tetapi tidak ada yang memicunya bila dapur sudah tutup;
--   * tombol "Selesai" di CashierView adalah dead code -- syaratnya
--     `paid && kitchenDone && !closed`, padahal isOrderClosed() = CANCELLED ||
--     isOrderPaid(), jadi `!closed` selalu false ketika `paid` true.
-- Akibatnya meja tidak bisa dipakai lagi dan QR self-order-nya mati.
--
-- Perbaikan: LUNAS = urusan meja selesai. Lepas meja begitu
-- payment_status = 'PAID' (atau status = 'CANCELLED'), tidak lagi menunggu
-- COMPLETED. Ini menyamakan DB dengan semantik yang sudah dipakai UI kasir
-- (isOrderClosed = CANCELLED || PAID).
--
-- Sekaligus: meja yang self-order-nya aktif dikembalikan ke 'READY' (bukan
-- 'DISABLED'), supaya QR permanen di meja itu langsung bisa dipakai tamu
-- berikutnya tanpa kasir harus mengaktifkan ulang. Invarian
-- "READY => self_order_enabled = true" tetap terjaga karena status diturunkan
-- dari nilai self_order_enabled baris itu sendiri, yang tidak pernah diubah
-- selama meja OCCUPIED.

begin;

create or replace function public.finalize_paid_order_table_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Order dine-in pindah meja A -> B (atau jadi TAKE_AWAY): lepas meja lama.
  if tg_op = 'UPDATE'
     and old.table_id is not null
     and old.table_id is distinct from new.table_id then
    update public.restaurant_tables
    set status = case when self_order_enabled then 'READY' else 'DISABLED' end,
        active_order_id = null,
        updated_at = now()
    where id = old.table_id
      and branch_id = old.branch_id
      and (active_order_id is null or active_order_id = new.id);
  end if;

  if new.table_id is not null then
    -- BEDA dari 202608140024: dulu `payment_status = 'PAID' and status = 'COMPLETED'`.
    if new.payment_status = 'PAID' or new.status = 'CANCELLED' then
      update public.restaurant_tables
      set status = case when self_order_enabled then 'READY' else 'DISABLED' end,
          active_order_id = null,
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

-- Trigger lama (constraint trigger deferrable dari 202608140024) tetap dipakai;
-- create or replace di atas sudah cukup. Dibuat ulang hanya bila hilang.
do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'orders_finalize_paid_table_state'
      and tgrelid = 'public.orders'::regclass
  ) then
    create constraint trigger orders_finalize_paid_table_state
    after insert or update of payment_status, status, table_id on public.orders
    deferrable initially deferred
    for each row
    execute function public.finalize_paid_order_table_state();
  end if;
end;
$$;

-- Bebaskan meja yang sudah terlanjur terkunci oleh aturan lama.
update public.restaurant_tables t
set status = case when t.self_order_enabled then 'READY' else 'DISABLED' end,
    active_order_id = null,
    updated_at = now()
from public.orders o
where o.id = t.active_order_id
  and (o.payment_status = 'PAID' or o.status = 'CANCELLED');

-- Meja menunjuk order yang sudah tidak ada: lepaskan juga.
update public.restaurant_tables t
set status = case when t.self_order_enabled then 'READY' else 'DISABLED' end,
    active_order_id = null,
    updated_at = now()
where t.active_order_id is not null
  and not exists (select 1 from public.orders o where o.id = t.active_order_id);

revoke all on function public.finalize_paid_order_table_state() from public, anon, authenticated;
grant execute on function public.finalize_paid_order_table_state() to service_role;

commit;
