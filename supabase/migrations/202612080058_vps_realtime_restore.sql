-- Pulihkan realtime operasional setelah pindah dari Supabase Free Tier ke VPS.
--
-- Migration 202609270057_realtime_orders_only membatasi realtime hanya ke
-- siklus order demi kuota Free Tier. Di VPS (Supabase self-host) batas itu
-- tidak berlaku lagi, jadi trigger broadcast + RLS policy dikembalikan persis
-- seperti definisi aslinya di 202608130018 dan 202608130019.
--
-- Catatan: 057 juga menghapus expense_income_operational_broadcast; trigger itu
-- ikut dipulihkan di sini (tidak tercantum di catatan handoff awal).
--
-- Fungsi broadcast_* sengaja tidak pernah dihapus oleh 057, jadi cukup
-- membuat ulang trigger-nya. Idempoten: aman dijalankan ulang.

begin;

-- Shift kasir --------------------------------------------------------------
drop trigger if exists cashier_shifts_branch_broadcast on public.cashier_shifts;
create trigger cashier_shifts_branch_broadcast
after insert or update or delete on public.cashier_shifts
for each row execute function public.broadcast_shift_change();

-- Operasional cabang -------------------------------------------------------
drop trigger if exists restaurant_tables_operational_broadcast on public.restaurant_tables;
create trigger restaurant_tables_operational_broadcast
after insert or update or delete on public.restaurant_tables
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists menu_items_operational_broadcast on public.menu_items;
create trigger menu_items_operational_broadcast
after insert or update or delete on public.menu_items
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists raw_materials_operational_broadcast on public.raw_materials;
create trigger raw_materials_operational_broadcast
after insert or update or delete on public.raw_materials
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists condiment_groups_operational_broadcast on public.condiment_groups;
create trigger condiment_groups_operational_broadcast
after insert or update or delete on public.condiment_groups
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists condiment_options_operational_broadcast on public.condiment_options;
create trigger condiment_options_operational_broadcast
after insert or update or delete on public.condiment_options
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists branch_config_operational_broadcast on public.branch_operational_config;
create trigger branch_config_operational_broadcast
after insert or update or delete on public.branch_operational_config
for each row execute function public.broadcast_branch_operational_change();

drop trigger if exists expense_income_operational_broadcast on public.expense_income_records;
create trigger expense_income_operational_broadcast
after insert or update or delete on public.expense_income_records
for each row execute function public.broadcast_branch_operational_change();

-- Fungsi ini tidak ada di DB LAMA, jadi tidak ikut ter-restore.
-- Definisi diambil apa adanya dari 202608130019_realtime_free_tier_optimization.sql.
create or replace function public.broadcast_menu_ingredient_change()
returns trigger
security definer
language plpgsql
set search_path = public
as $$
declare
  v_branch_id uuid;
begin
  select branch_id into v_branch_id
  from public.menu_items
  where id = coalesce(new.menu_item_id, old.menu_item_id);

  if v_branch_id is not null then
    perform realtime.send(
      jsonb_build_object('table', tg_table_name, 'operation', tg_op),
      tg_op,
      'branch:' || v_branch_id::text || ':operations',
      true
    );
  end if;
  return null;
end;
$$;

drop trigger if exists menu_item_ingredients_operational_broadcast on public.menu_item_ingredients;
create trigger menu_item_ingredients_operational_broadcast
after insert or update or delete on public.menu_item_ingredients
for each row execute function public.broadcast_menu_ingredient_change();

-- RLS: anggota cabang boleh menerima broadcast cabangnya saja ---------------
drop policy if exists branch_members_receive_shift_broadcasts on realtime.messages;
create policy branch_members_receive_shift_broadcasts
on realtime.messages for select to authenticated
using (
  exists (
    select 1 from public.branch_members bm
    where bm.user_id = (select auth.uid())
      and bm.is_active
      and realtime.topic() = 'branch:' || bm.branch_id::text || ':shift'
  )
);

drop policy if exists branch_members_receive_operational_broadcasts on realtime.messages;
create policy branch_members_receive_operational_broadcasts
on realtime.messages for select to authenticated
using (
  exists (
    select 1 from public.branch_members bm
    where bm.user_id = (select auth.uid())
      and bm.is_active
      and realtime.topic() = 'branch:' || bm.branch_id::text || ':operations'
  )
);

-- Self-order menunjuk ke host VPS, bukan deployment Vercel lama -------------
update public.branch_operational_config
   set self_order_base_url = 'https://pos.ggsupply.id',
       updated_at = now()
 where self_order_base_url is distinct from 'https://pos.ggsupply.id';

commit;
