# Panduan Migrasi 078 — Disiplin, Peringatan Otomatis & Evaluasi Karyawan

Berkas: `supabase/migrations/202612210078_hr_discipline_warnings.sql`
(1 file — 1 kali jalan; aman diulang).

> **Status produksi:** sudah diterapkan ke `ggsupply-supabase-zaht9r-db-1` pada
> 21 Desember 2026. Verifikasi: tabel `hr_discipline_warnings` ada, RLS aktif,
> kolom `branch_hr_config.discipline_rules` ada (jsonb), constraint notifikasi
> memuat `DISCIPLINE_WARNING`, aturan default terpasang di cabang HR.
> Backup sebelum migrasi: `/root/pos-pro-backup-pre078-20261221.dump` (8,2 MB).

## Apa yang ditambahkan

| Objek | Fungsi |
|---|---|
| `branch_hr_config.discipline_rules` (jsonb) | Aturan evaluasi: ambang terlambat/alpha/lupa clock-out per level SP1–SP3, pesan & konsekuensi, opsi otomatis/notifikasi/konfirmasi |
| `hr_discipline_warnings` | Riwayat peringatan: level, kode (SP1/SP2/SP3), pesan, metrik, status (`ACTIVE → ACKNOWLEDGED → RESOLVED/REVOKED`), aksi yang disarankan, siapa & kapan |
| Index unik `(tenant_id,user_id,period,level)` | Idempoten — evaluasi ulang tidak menggandakan peringatan |
| RLS | Karyawan hanya bisa membaca peringatan miliknya; penulisan semua lewat server (service_role) |
| `hr_notifications.kind` + `DISCIPLINE_WARNING` | Peringatan masuk kotak masuk HR & lonceng notifikasi (APK/in-app) |

Tidak ada data lama yang diubah/dihapus.

## Cara menjalankan (VPS/Coolify)

1. Backup database (seperti biasa).
2. Kirim file ke server lalu jalankan via container DB:

```powershell
scp "D:\Project\VPS-MIGRASI\apps\pos-pro\supabase\migrations\202612210078_hr_discipline_warnings.sql" root@31.97.221.55:/tmp/078.sql
```

```bash
ssh root@31.97.221.55
docker cp /tmp/078.sql ggsupply-supabase-zaht9r-db-1:/tmp/078.sql
docker exec -it ggsupply-supabase-zaht9r-db-1 sh -lc '
  psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f /tmp/078.sql
'
```

Yang diharapkan: `BEGIN` → `ALTER TABLE` → `CREATE TABLE` → ... → `COMMIT` → `NOTIFY`.

3. Verifikasi:

```bash
docker exec -it ggsupply-supabase-zaht9r-db-1 sh -lc '
  psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off -c "
    select to_regclass('\''public.hr_discipline_warnings'\'') as tabel,
           exists(select 1 from information_schema.columns
                  where table_name='\''branch_hr_config'\'' and column_name='\''discipline_rules'\'') as kolom_aturan;
  "
'
```

4. Deploy aplikasi (build ini) lalu buka **Absensi → HR Panel → Disiplin & Evaluasi**.

## Tanpa migrasi ini

- Aplikasi tetap berjalan; tab Disiplin menampilkan peringatan bahwa tabel belum ada.
- Aturan disiplin belum bisa disimpan (pesan error menyebut migrasi 078).
- Evaluasi KPI belum bisa menerbitkan peringatan.

## Setelah migrasi

Lihat [AUDIT-DISIPLIN-DAN-TOPPING-POS-2026-12-21.md](AUDIT-DISIPLIN-DAN-TOPPING-POS-2026-12-21.md) untuk alur kerja, contoh aturan, dan catatan legal.
