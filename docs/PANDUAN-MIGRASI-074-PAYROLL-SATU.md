# Panduan Migrasi 074 — Penggajian & Kebijakan HR Satu untuk Semua Cabang

File migrasi: `supabase/migrations/202612150074_hr_payroll_tenant_home.sql`

## Apa yang berubah

| Sebelum | Sesudah |
|---|---|
| Profil gaji, periode, slip, bonus, kebijakan HR tersimpan **per cabang** | Semuanya tersimpan di **satu cabang HR** (BGR-01 Pasirmulya) dan dipakai dari cabang mana pun |
| Ganti cabang di header = ganti data payroll | Data payroll sama di semua cabang |
| Toggle "Outlet ini / Semua Cabang" di HR | Dihapus — HR selalu satu |

Tetap per cabang: menu, inventori, transaksi, shift kasir, meja, titik absen.
Absen tetap dicatat di cabang tempat karyawan absen, dan dihitung lintas cabang
saat finalisasi gaji.

## Apa yang dilakukan migrasi

1. **Pengaman** — berhenti dengan pesan jelas bila ada karyawan yang punya lebih
   dari satu profil gaji aktif. Tidak memilih nominal diam-diam.
2. Menambah kolom `tenants.hr_branch_id` (cabang HR).
3. Mengisinya otomatis: cabang yang sudah memegang data payroll/HR (BGR-01).
4. Menambah indeks unik: satu profil gaji aktif per karyawan per usaha.

Tidak ada baris yang dipindah, diubah, atau dihapus.

## Kondisi data saat panduan ditulis (15 Des 2026)

- Profil gaji: 2 (Ardiansyah, Citra) — keduanya di BGR-01, tidak ada ganda.
- Kebijakan HR: 1 baris, di BGR-01.
- Periode/slip gaji: belum ada yang difinalisasi.
- Kasbon disetujui: 2, di BGR-01.
- Uji coba (transaksi dibatalkan) di database produksi: lulus, cabang HR = BGR-01.

## Urutan rilis (wajib berurutan)

Kode baru aman dijalankan sebelum maupun sesudah migrasi (tanpa kolom baru ia
kembali ke perilaku lama). Tetapi **terapkan migrasi dulu**, baru push kode,
supaya tidak ada jeda di mana kasbon dari BGR-02 tercatat di BGR-02.

### Langkah 1 — Cadangkan tabel yang disentuh (±1 menit)

```bash
ssh root@31.97.221.55 "docker exec ggsupply-supabase-zaht9r-db-1 pg_dump -U postgres -d postgres \
  -t public.tenants -t public.payroll_profiles --data-only --column-inserts \
  > /root/backup-sebelum-074-$(date +%Y%m%d-%H%M).sql && ls -la /root/backup-sebelum-074-*"
```

### Langkah 2 — Uji coba tanpa menyimpan (dry run)

Jalankan isi migrasi tetapi ganti `commit;` dengan `rollback;`. Hasil yang benar:
`UPDATE 1`, `CREATE INDEX`, lalu `ROLLBACK`.

```bash
cd D:/Project/VPS-MIGRASI/apps/pos-pro
sed 's/^commit;$/rollback;/' supabase/migrations/202612150074_hr_payroll_tenant_home.sql > /tmp/074-dry.sql
scp /tmp/074-dry.sql root@31.97.221.55:/tmp/074-dry.sql
ssh root@31.97.221.55 "docker exec -i ggsupply-supabase-zaht9r-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 < /tmp/074-dry.sql"
```

Bila muncul `Profil gaji ganda harus diselesaikan dulu ...`: nonaktifkan profil
yang salah di menu Payroll (atau minta Claude menyiapkan SQL-nya), lalu ulangi.

### Langkah 3 — Terapkan migrasi

```bash
scp supabase/migrations/202612150074_hr_payroll_tenant_home.sql root@31.97.221.55:/tmp/074.sql
ssh root@31.97.221.55 "docker exec -i ggsupply-supabase-zaht9r-db-1 psql -U postgres -d postgres -v ON_ERROR_STOP=1 < /tmp/074.sql"
```

### Langkah 4 — Periksa hasil

```bash
ssh root@31.97.221.55 "docker exec ggsupply-supabase-zaht9r-db-1 psql -U postgres -d postgres -c \
  \"select t.slug, b.code as cabang_hr from public.tenants t left join public.branches b on b.id = t.hr_branch_id;\" -c \
  \"select indexname from pg_indexes where indexname = 'payroll_profiles_one_active_per_tenant_user';\""
```

Harus tampil `bakso-ujo | BGR-01` dan nama indeksnya.

### Langkah 5 — Push kode ke main

Dokploy otomatis membangun dan merilis (±3–7 menit). Cek status deploy di Dokploy
(kolom `status` = `done`). Bila gagal karena koneksi ke GitHub, jalankan ulang
deploy dari Dokploy.

### Langkah 6 — Uji di aplikasi (owner)

1. Buka Absensi → Payroll di cabang **Pasirmulya**: catat profil gaji & kebijakan HR.
2. Ganti cabang di header ke **Blok F**: data payroll & kebijakan HR harus **sama**.
3. Karyawan ajukan kasbon kecil dari Blok F → muncul di antrean; setujui; kasbon
   tercatat dan dipotong di payroll yang sama.
4. Finalisasi payroll periode berjalan (bisa diulang selama belum dibayar/dikunci):
   hari hadir mencakup absen di kedua cabang.

## Pembatalan

Kode baru otomatis kembali ke perilaku lama bila kolom dihapus.

```sql
drop index if exists public.payroll_profiles_one_active_per_tenant_user;
alter table public.tenants drop column if exists hr_branch_id;
```

## Memindahkan cabang HR (bila suatu saat pusat berubah)

Hanya aman sebelum ada periode gaji di cabang HR yang baru, dan data lama harus
dipindah bersama. Jangan ubah `hr_branch_id` tanpa rencana pemindahan data.
