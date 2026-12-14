# Cara Menjalankan Migrasi 067–069 (POS-Pro)

Berkas siap pakai:

- `supabase/APPLY-20261214-067-069.sql` — bundle ketiga migration, tempel sekali.
- `supabase/verify-20261214-067-069.sql` — pemeriksaan read-only setelah apply.
- Sumber asli: `supabase/migrations/202612140067_*`, `...068_*`, `...069_*`.

Urutan **wajib** 067 → 068 → 069 (sudah tersusun di bundle). Jangan menjalankan
069 sebelum 068 karena 069 mengubah tabel `attendance_sessions` yang dibuat 068.

---

## 1. Jalankan di container mana?

Database POS-Pro adalah **PostgreSQL milik Supabase self-hosted** di server
Coolify. Pada tangkapan layar, stack-nya bernama `ggsupply-supabase-zaht9r-*`.
Yang benar untuk menjalankan SQL adalah **container database** — biasanya
`ggsupply-supabase-zaht9r-db-1` (cari yang mengandung `db`/`postgres`).

| Container | Boleh dipakai? | Keterangan |
|---|---|---|
| `...-db-1` / `supabase-db` | ✅ **Ya** | PostgreSQL asli tempat tabel POS-Pro berada |
| `...-studio-1` | ✅ Lewat UI-nya | Studio → SQL Editor mengeksekusi SQL ke database (cara termudah) |
| `...-supavisor-1` | ❌ Tidak | Pooler koneksi; jangan jalankan DDL di sini |
| `...-rest-1` / `...-api-gw-1` | ❌ Tidak | PostgREST / Kong, bukan database |
| `...-meta-1` | ❌ Tidak | postgres-meta, hanya metadata untuk Studio |
| `...-auth-1`, `-storage-1`, dll. | ❌ Tidak | Service lain, bukan database |

**Rekomendasi: pakai Supabase Studio** (container `...-studio-1`) → menu
**SQL Editor** → tempel isi `APPLY-20261214-067-069.sql` → **Run**. Ini tidak
perlu akses SSH dan otomatis berjalan sebagai role database yang berwenang.

---

## 2. Backup dulu (wajib)

Studio: **Database → Backups** (jika tersedia), atau dari server:

```bash
# ganti <DB_CONTAINER> dengan nama container database
docker exec <DB_CONTAINER> sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -U postgres -d postgres -Fc' \
  > backup-pos-$(date +%F-%H%M).dump
```

Simpan berkas dump di luar container. Jangan lanjut tanpa backup.

---

## 3. Jalankan bundle

### Opsi A — Supabase Studio (disarankan)

1. Buka URL Studio (domain yang Anda pakai untuk Supabase Studio).
2. Login dengan akun dashboard.
3. **SQL Editor → New query**.
4. Buka `APPLY-20261214-067-069.sql`, **salin seluruh isi**, tempel, klik **Run**.
5. Tunggu sampai selesai tanpa error. Bundle berisi tiga blok
   `begin; ... commit;` sehingga bila satu blok gagal, blok itu dibatalkan utuh.

### Opsi B — psql di dalam container database

```bash
# 1) cari nama container database
docker ps --format '{{.Names}}' | grep -Ei 'supabase.*(db|postgres)'

# 2) salin bundle ke container (jalankan dari folder supabase/)
docker cp APPLY-20261214-067-069.sql <DB_CONTAINER>:/tmp/apply.sql

# 3) eksekusi; ON_ERROR_STOP membuat psql berhenti pada error pertama
docker exec -it <DB_CONTAINER> sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f /tmp/apply.sql'
```

Jika nama database bukan `postgres`, sesuaikan `-d` dengan env `POSTGRES_DB`.

> Di Coolify Anda juga bisa memakai tombol **Terminal/Execute Command** pada
> service database, lalu menjalankan perintah psql di atas tanpa SSH manual.

---

## 4. Verifikasi

Jalankan `verify-20261214-067-069.sql` di SQL Editor (atau
`psql -f verify-...sql`). Yang diharapkan:

1. Enam objek (`branch_shift_templates`, `staff_shift_assignments`,
   `shift_swap_requests`, `attendance_locations`, `staff_attendance_locations`,
   `attendance_sessions`) dan RPC `approve_shift_swap` bernilai **true**.
2. Kolom baru muncul: `attendance_events.assignment_id/location_id/session_id`,
   `attendance_sessions.assignment_id`, `branch_hr_config.schedule_rules`.
3. `branch_shift_templates` berisi minimal 3 baris per cabang (PAGI/SIANG/SORE)
   dan `attendance_locations` minimal 1 titik per cabang yang punya koordinat.
4. RLS aktif (`relrowsecurity = true`) pada enam tabel baru.
5. `schedule_rules` berisi `minGapMinutes`, `maxSessionsPerDay`, `maxHoursPerDay`,
   `crossBranchEnabled`.

Bundle sudah diakhiri `notify pgrst, 'reload schema';` agar PostgREST langsung
mengenali tabel baru. Bila API masih menjawab “table not found”, jalankan sekali:

```sql
notify pgrst, 'reload schema';
```

---

## 5. Setelah migrasi

1. Deploy aplikasi POS-Pro (push `main` → Coolify/Dokploy, atau klik Deploy).
2. Buka **Absensi → HR Panel → JADWAL SHIFT** (manajer) untuk menyusun jadwal
   per hari; tab akan menampilkan error jelas bila migrasi belum terbaca.
3. Buka **layar absensi** di HP: titik absen cabang muncul, dan karyawan yang
   masih clock-in di cabang lain mendapat banner “masih tercatat masuk”.
4. Uji skenario 3 lokasi: clock-in cabang A → clock-out cabang A → clock-in
   cabang B (jeda ≥ 15 menit bila beda cabang) → clock-out cabang B.
5. Uji **Akuntansi → Rekomendasi** setelah deploy: kartu rekomendasi muncul dan
   riwayat pengabaian bisa dipulihkan.

---

## 6. Bila ada error

| Pesan | Penyebab umum | Tindakan |
|---|---|---|
| `relation "..." already exists` | Objek pernah dibuat manual | Bundle memakai `if not exists`; bila tetap muncul, jalankan bagian yang gagal saja |
| `permission denied` | Bukan role database berwenang | Jalankan lewat Studio SQL Editor atau `-U postgres` di container db |
| `column "..." does not exist` | 069 dijalankan sebelum 068 | Jalankan ulang berurutan: 068 lalu 069 |
| `function set_updated_at() does not exist` | Database bukan hasil migration 001–066 | Pastikan menunjuk database POS-Pro yang benar |
| API: `Could not find the table ... in the schema cache` | PostgREST belum reload | `notify pgrst, 'reload schema';` lalu coba lagi |

**Rollback:** tidak ada down-migration otomatis. Bila perlu membatalkan, pulihkan
dari dump yang dibuat pada langkah 2 (atau buang objek baru secara manual setelah
backup). Jangan menghapus tabel yang sudah berisi data tanpa backup.

---

## 7. Catatan keamanan

- Jalankan hanya di database POS-Pro, bukan database tenant/aplikasi lain di
  server yang sama.
- Jangan menempel service key/secret ke SQL Editor.
- Setelah migrasi, rotasi kredensial lama tetap disarankan (lihat
  `docs/AUDIT-MIGRASI-2026-12-12.md`).
