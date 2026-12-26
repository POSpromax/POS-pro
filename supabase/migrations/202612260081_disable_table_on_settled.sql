-- Aturan meja: abu (DISABLED) = mati, hijau (READY) = diaktifkan kasir, merah
-- (OCCUPIED) = ada bill. Begitu pembayaran terkonfirmasi atau bill dibatalkan,
-- meja kembali abu dan harus diaktifkan lagi untuk tamu berikutnya.
--
-- Migrasi 059/060 mengembalikan meja ke READY otomatis setelah lunas.
-- QR permanen tidak berubah. Aman dijalankan sebelum/sesudah deploy dan aman
-- diulang; status meja yang sekarang tidak disentuh.

begin;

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
      update public.restaurant_tables
      set status = 'DISABLED',
          self_order_enabled = false,
          active_order_id = null,
          self_order_session_token_hash = null,
          self_order_session_expires_at = null,
          updated_at = now()
      where id = old.table_id
        and branch_id = old.branch_id
        and active_order_id = new.id;
    end if;
  end if;

  if new.table_id is null then
    return new;
  end if;

  if v_settled then
    -- Order lunas masih diperbarui dapur (COOKING -> COMPLETED). Pembaruan itu tidak
    -- boleh mematikan meja yang sudah diaktifkan lagi untuk tamu berikutnya, jadi
    -- meja tanpa bill hanya ditutup pada saat order BARU menjadi lunas/batal.
    update public.restaurant_tables
    set status = 'DISABLED',
        self_order_enabled = false,
        active_order_id = null,
        self_order_session_token_hash = null,
        self_order_session_expires_at = null,
        updated_at = now()
    where id = new.table_id
      and branch_id = new.branch_id
      and (active_order_id = new.id or (active_order_id is null and not v_was_settled));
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

revoke all on function public.finalize_paid_order_table_state() from public, anon, authenticated;
grant execute on function public.finalize_paid_order_table_state() to service_role;

commit;
