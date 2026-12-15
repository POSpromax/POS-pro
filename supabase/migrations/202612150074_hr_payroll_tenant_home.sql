-- 074 — Penggajian & kebijakan HR menjadi SATU per tenant ("cabang HR").
--
-- Keputusan pemilik (15-12-2026): karyawan & seluruh HR (absensi, izin, kasbon,
-- penggajian, kebijakan HR) dikelola satu untuk semua cabang. Menu, inventori,
-- dan transaksi tetap per cabang.
--
-- Cara: setiap tenant menunjuk satu cabang sebagai rumah data HR. Semua profil
-- gaji, periode, slip, bonus, dan kebijakan HR dibaca/ditulis di cabang itu dari
-- cabang mana pun pengguna membuka aplikasi. Absensi tetap dicatat di cabang
-- tempat absen dilakukan dan dihitung lintas cabang saat finalisasi.
--
-- Migrasi ini HANYA MENAMBAH struktur. Tidak ada baris yang dipindah, diubah,
-- atau dihapus; tabel payroll lama tetap utuh. Profil gaji ganda antar cabang
-- tidak dipilih diam-diam: migrasi berhenti dan menyebutkan karyawannya.

begin;

-- 1. Pengaman: hentikan bila ada karyawan dengan >1 profil gaji aktif.
do $$
declare
  v_conflicts text;
begin
  select string_agg(format('%s (user %s, %s profil)', coalesce(p.display_name, '?'), x.user_id, x.n), '; ')
    into v_conflicts
  from (
    select tenant_id, user_id, count(*) as n
    from public.payroll_profiles
    where is_active
    group by tenant_id, user_id
    having count(*) > 1
  ) x
  left join public.user_profiles p on p.user_id = x.user_id;

  if v_conflicts is not null then
    raise exception 'Profil gaji ganda harus diselesaikan dulu (nonaktifkan salah satu): %', v_conflicts;
  end if;
end $$;

-- 2. Cabang HR per tenant.
alter table public.tenants
  add column if not exists hr_branch_id uuid references public.branches(id) on delete set null;

comment on column public.tenants.hr_branch_id is
  'Cabang rumah data HR (profil gaji, periode, slip, bonus, kebijakan HR) untuk seluruh cabang tenant.';

-- 3. Isi awal: cabang yang sudah memegang data payroll/HR, lalu cabang aktif tertua.
update public.tenants t
set hr_branch_id = pick.branch_id
from (
  select distinct on (b.tenant_id) b.tenant_id, b.id as branch_id
  from public.branches b
  left join lateral (
    select
      (select count(*) from public.payroll_profiles pp where pp.branch_id = b.id) +
      (select count(*) from public.payroll_periods pr where pr.branch_id = b.id) +
      (select count(*) from public.branch_hr_config hc where hc.branch_id = b.id) as hr_rows
  ) score on true
  where b.is_active
  order by b.tenant_id, score.hr_rows desc, b.created_at asc, b.code asc
) pick
where pick.tenant_id = t.id
  and t.hr_branch_id is null;

-- 4. Satu profil gaji aktif per karyawan per tenant.
create unique index if not exists payroll_profiles_one_active_per_tenant_user
  on public.payroll_profiles (tenant_id, user_id)
  where is_active;

commit;

-- Pembatalan (bila diperlukan, tidak menyentuh data):
--   drop index if exists public.payroll_profiles_one_active_per_tenant_user;
--   alter table public.tenants drop column if exists hr_branch_id;
