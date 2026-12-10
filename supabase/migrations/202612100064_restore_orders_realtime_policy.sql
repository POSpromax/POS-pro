-- Kanal privat branch:<id>:orders tidak punya policy SELECT di db-pos VPS,
-- sehingga setiap tablet ditolak "Unauthorized" dan sinkron pesanan antar
-- perangkat (kasir <-> KDS <-> owner) jatuh ke polling. Trigger
-- orders_broadcast_change tetap mengirim pesan yang tak pernah diterima.
-- Isolasi tenant tetap: hanya anggota aktif cabang itu yang dapat membaca.
begin;
drop policy if exists branch_members_receive_order_broadcasts on realtime.messages;
create policy branch_members_receive_order_broadcasts
on realtime.messages for select to authenticated
using (
  exists (
    select 1
    from public.branch_members bm
    where bm.user_id = (select auth.uid())
      and bm.is_active
      and realtime.topic() = 'branch:' || bm.branch_id::text || ':orders'
  )
);
commit;
