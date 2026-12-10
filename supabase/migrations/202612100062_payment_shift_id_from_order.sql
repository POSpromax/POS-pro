-- Perbaikan: checkout_order (bayar langsung di kasir) menyisipkan payments TANPA
-- shift_id. Sejak penutupan shift menghitung kas diharapkan di server dari
-- payments.shift_id, shift dengan pembayaran tunai langsung menghasilkan
-- expected_cash terlalu kecil -- bahkan negatif -- sehingga UPDATE ditolak
-- cashier_shifts_expected_cash_check dan shift tidak bisa ditutup (9 Des 2026).
--
-- Aditif: hanya mengisi shift_id yang NULL, tidak mengubah baris lain.

begin;

create or replace function public.payments_fill_shift_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.shift_id is null and new.order_id is not null then
    select coalesce(
             o.paid_shift_id,
             case when o.shift_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  then o.shift_id::uuid end
           )
      into new.shift_id
      from public.orders o
     where o.id = new.order_id;

    -- Jangan sampai FK gagal dan membatalkan checkout.
    if new.shift_id is not null
       and not exists (select 1 from public.cashier_shifts s where s.id = new.shift_id) then
      new.shift_id := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists payments_fill_shift_id on public.payments;
create trigger payments_fill_shift_id
  before insert or update of shift_id, order_id on public.payments
  for each row execute function public.payments_fill_shift_id();

-- Backfill data lama: atribusikan pembayaran ke shift tempat order dilunasi.
update public.payments p
   set shift_id = o.paid_shift_id
  from public.orders o
 where o.id = p.order_id
   and p.shift_id is null
   and o.paid_shift_id is not null
   and exists (select 1 from public.cashier_shifts s where s.id = o.paid_shift_id);

commit;
