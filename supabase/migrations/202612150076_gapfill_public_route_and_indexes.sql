-- 076 — Susulan bagian migration 022 yang tidak pernah sampai ke database VPS.
--
-- Audit 15-12-2026: database produksi dibangun dari salinan cloud lama yang
-- hanya memuat sebagian 022. Yang hilang dan masih dipakai kode:
--   * branch_operational_config.public_order_slug (+ format & unik) — dipakai
--     publicCatalog, publicSelfOrderStatus, dan branchManagement (membuat
--     cabang baru GAGAL tanpa kolom ini).
--   * dua indeks performa pesanan aktif & pembayaran per shift.
--
-- Sengaja TIDAK disertakan:
--   * set_payment_shift_attribution (022) — digantikan payments_fill_shift_id (062).
--   * 047 guard_paid_order_status_progress — bertentangan dengan tombol
--     "Kembalikan" di layar dapur yang memundurkan tiket selesai.
--   * kolom qr_* (016) — tidak dipakai kode.
--
-- Hanya menambah struktur + mengisi slug 01/02 untuk dua cabang yang ada.

begin;

alter table public.branch_operational_config
  add column if not exists public_order_slug text;

alter table public.branch_operational_config
  drop constraint if exists branch_operational_config_public_order_slug_format;
alter table public.branch_operational_config
  add constraint branch_operational_config_public_order_slug_format
  check (public_order_slug is null or public_order_slug ~ '^[a-z0-9][a-z0-9-]{0,31}$');

create unique index if not exists branch_operational_config_public_order_slug_uidx
  on public.branch_operational_config(public_order_slug)
  where public_order_slug is not null;

update public.branch_operational_config
set public_order_slug = case branch_id
  when '00000000-0000-4000-a000-000000000010'::uuid then '01'
  when '00000000-0000-4000-a000-000000000020'::uuid then '02'
end
where public_order_slug is null
  and branch_id in (
    '00000000-0000-4000-a000-000000000010'::uuid,
    '00000000-0000-4000-a000-000000000020'::uuid
  );

create index if not exists orders_branch_open_lifecycle_idx
  on public.orders(branch_id, created_at desc)
  where status <> 'CANCELLED'
    and (status <> 'COMPLETED' or payment_status <> 'PAID');

create index if not exists payments_branch_shift_paid_idx
  on public.payments(branch_id, shift_id, paid_at desc)
  where status = 'PAID';

commit;

-- Pembatalan:
--   drop index if exists public.payments_branch_shift_paid_idx;
--   drop index if exists public.orders_branch_open_lifecycle_idx;
--   drop index if exists public.branch_operational_config_public_order_slug_uidx;
--   alter table public.branch_operational_config drop constraint if exists branch_operational_config_public_order_slug_format;
--   alter table public.branch_operational_config drop column if exists public_order_slug;
