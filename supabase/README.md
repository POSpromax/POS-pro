# Supabase setup

Perbaikan UI/workflow 14 Agustus 2026 tidak menambah migration baru. Status buka
Self-order memakai tabel `cashier_shifts` yang sudah ada, konfigurasi fee merchant
masuk ke override profil cabang yang sudah tersedia, dan void tetap memakai RPC
`void_order`. Jangan membuat atau mengulang SQL hanya untuk perubahan tersebut.

1. Create a Supabase project in the same/nearest region as Vercel Functions.
2. Run migrations in filename order with the Supabase CLI or SQL editor.
3. Migration `001` creates the cloud foundation. Migration `002` adds tenant
   consistency, hashed PIN credentials, devices, schedules, cashier shifts,
   attendance, self-order sessions, order events, and audit logs.
4. Add only the project URL and publishable key to `VITE_*` variables.
5. Never expose a secret/service-role key in the browser.
6. Seed the first tenant, branch, Auth user, profile, and branch membership from
   a server-side/admin process.

`set_staff_pin` and `verify_staff_pin` are executable only by `service_role`.
Never call them directly from the browser. The Vercel PIN endpoint verifies the
PIN server-side and exchanges a generated one-time token for a Supabase Auth
session. Direct anonymous writes to attendance, audit, credential, and
self-order-session tables are intentionally unavailable.

Data operasional produksi menggunakan Supabase sebagai sumber kebenaran. Browser
storage hanya dipakai untuk konfigurasi perangkat, sesi terminal, dan antrean
order offline yang belum berhasil dikirim. Jangan menambahkan kembali broadcast
array data atau listener `storage` sebagai mekanisme sinkronisasi antarperangkat.

Migrasi `202608130018_operational_realtime.sql` menutup policy kanal sinkronisasi
localStorage lama dan menggantinya dengan event database privat per cabang.

Migrasi operasional terbaru harus dijalankan berurutan setelah `021` dan `022`:

1. `202608140023_atomic_self_order_table_claim.sql` mengunci meja `READY` dan
   membuat Self-order dalam satu transaksi. Meja yang sudah `OCCUPIED` tidak
   dapat dipakai ulang sampai order lunas dan selesai.
2. `202608140024_branch_hr_configuration.sql` menyimpan kebijakan HR per cabang:
   alasan izin yang tampil, status dibayar, hari kerja, dan toleransi penalti
   keterlambatan.

Urutan setelah `024` berlanjut sampai `202608210048_expand_raw_material_units.sql`.
Jangan menganggap daftar singkat di atas sebagai daftar migration lengkap; sumber
kebenaran adalah urutan nama file di `supabase/migrations/`. Migration `046`
harus diterapkan setelah `045` dan diperlukan hanya untuk resep yang memakai
bahan custom (`custom_name`/`custom_cost`). Resep yang seluruhnya memakai bahan
master tetap kompatibel sebelum `046`, tetapi jangan mengaktifkan bahan custom
di produksi sampai migration tersebut terverifikasi.

Migration `047` wajib diterapkan setelah `046`. Migration ini mengunci progres
status order lunas agar tidak dapat mundur dari `COMPLETED` ke `COOKING`, serta
memperbaiki data lama yang seluruh item dapurnya sudah `DONE` tetapi status order
induknya masih terbuka. Trigger lifecycle meja yang sudah ada akan melepaskan
meja ketika perbaikan tersebut dijalankan.

Migration `048` wajib diterapkan setelah `047` dan menyelaraskan pilihan satuan
Inventory dengan constraint database (`porsi`, `pouch`, `bungkus`, dan `box`).
Migration ini idempoten terhadap constraint dan tidak mengubah saldo stok.

Migration `049` wajib diterapkan setelah `048`. Migration ini menambahkan RPC
mutasi cepat Inventory berbasis delta. Satu aksi tambah/kurang menghasilkan satu
transaksi atomik, satu baris ledger, dan tetap memvalidasi cabang serta role.

Migration `050` wajib diterapkan setelah `049`. Migration ini memindahkan proses
pembuatan bahan dan menu baru ke RPC terproteksi yang menentukan tenant dari
cabang tervalidasi. RLS tetap aktif; RPC hanya dapat dipanggil session dengan
membership dan role cabang yang sesuai.

Migration `051` wajib diterapkan setelah `050`. Migration ini membuat simpan
menu beserta resep serta simpan/hapus grup isian dan topping menjadi transaksi
atomik. Kegagalan salah satu langkah membatalkan seluruh perubahan sehingga
tidak ada menu tanpa resep atau konfigurasi condiment yang tersimpan separuh.

Migration `052` wajib diterapkan setelah `051` untuk model operasional tempat
Kasir juga bertindak sebagai kepala outlet. KASIR mendapat CRUD master bahan dan
menu hanya pada cabang membership aktifnya. Hak reset massal katalog tetap tidak
diberikan kepada KASIR dari UI.

Migration `057` wajib diterapkan setelah seluruh migration sebelumnya. Migration
ini menonaktifkan trigger/policy broadcast shift dan master operasional; satu-
satunya broadcast yang tersisa adalah invalidation order cabang untuk POS/KDS.
Jalankan migration ini hanya setelah deployment aplikasi yang sudah tidak membuka
kanal `:shift` maupun `:operations`.

Migration `202612140067_shift_schedule_per_day.sql` wajib diterapkan sebelum fitur
jadwal per hari dipakai. Migration ini menambah `branch_shift_templates`,
`staff_shift_assignments` (jadwal per tanggal, per cabang, termasuk pilihan
PAGI/SIANG/SORE atau jam manual), `shift_swap_requests`, RPC `approve_shift_swap`,
serta kolom `attendance_events.assignment_id`. Absensi mendahulukan jadwal
bertanggal; pola mingguan lama (`staff_schedules`) tetap dipakai sebagai cadangan.
Karyawan dapat dijadwalkan rolling ke cabang berbeda selama sudah menjadi anggota
aktif cabang tersebut di `branch_members`.

Migration `202612140068_attendance_locations_cross_branch.sql` wajib diterapkan
setelah `067` untuk titik absensi per cabang dan absensi lintas cabang. Migration
ini menambah `attendance_locations` (banyak titik per cabang, radius & akurasi
sendiri), `staff_attendance_locations` (pemetaan titik ke karyawan; kosong berarti
semua titik cabang), `attendance_sessions` (satu sesi OPEN per karyawan yang
menghubungkan CLOCK_IN di cabang A dengan CLOCK_OUT di cabang B), serta kolom
`attendance_events.location_id/session_id`. Titik lama dari
`tenant_config.attendance_config`/`profile_overrides` disalin otomatis menjadi
"Titik Utama" tiap cabang yang koordinatnya valid. Server tetap kompatibel bila
migration ini belum diterapkan (jatuh ke titik & pencocokan per cabang lama).

Migration `202612140069_multisite_schedule_rules.sql` wajib diterapkan setelah
`068` untuk karyawan yang bekerja di beberapa lokasi dalam sehari. Migration ini
menambah `branch_hr_config.schedule_rules` (jeda minimum antar-sesi, batas sesi
per hari, batas jam per hari, izin lintas cabang) dan
`attendance_sessions.assignment_id` agar sesi terhubung ke jadwal hari itu.
Server menolak jadwal tumpang-tindih antar-cabang serta absensi yang melewati
jeda/batas sesi/jam. Catatan: payroll masih dihitung per cabang; agregasi gaji
lintas cabang menunggu keputusan kebijakan (lihat
`docs/EVALUASI-MULTI-LOKASI-2026-12-14.md`).

Berkas operasional siap pakai untuk menerapkan ketiga migration di atas:

- `supabase/APPLY-20261214-067-069.sql` — bundle 067 → 068 → 069 sekali tempel.
- `supabase/verify-20261214-067-069.sql` — verifikasi read-only setelah apply.
- `docs/CARA-JALANKAN-MIGRASI-067-069.md` — panduan container, backup, dan
  langkah verifikasi.

Migration `202612140070_explicit_service_role_grants.sql` wajib diterapkan
setelah `067-069` bila migration dijalankan sebagai `supabase_admin` (POSTGRES_USER
Supabase self-hosted). Migration ini memberi `service_role` hak eksplisit pada
enam tabel baru + RPC `approve_shift_swap`, lalu memuat ulang schema cache
PostgREST. Tanpa ini API server bisa menjawab "table not found in schema cache"
walau tabelnya ada.

## Migration 073-077 (HR satu pintu, notifikasi, media VPS, gap-fill)

- `202612140073_hr_notifications.sql` — kotak notifikasi HR (`hr_notifications`) untuk
  izin, kasbon, tukar shift; realtime + RLS per penerima.
- `202612150074_hr_payroll_tenant_home.sql` — **satu rumah HR per tenant**:
  payroll, kebijakan HR, profil gaji, dan periode gaji dibaca/ditulis di satu
  cabang HR; absensi tetap tercatat di cabang tempat absen. Lihat
  `docs/PANDUAN-MIGRASI-074-PAYROLL-SATU.md` dan `docs/AUDIT-HR-SINKRONISASI-2026-12-15.md`.
- `202612150075_media_storage_bucket.sql` — bucket `media` di Supabase Storage VPS
  (menggantikan Cloudinary) untuk selfie, lampiran izin, foto menu, branding, avatar.
  `src/services/cloudinaryMedia.ts` memakai bucket ini; `src/utils/imageUrl.ts`
  mengubah URL Storage menjadi endpoint render/imgproxy (WebP, lebar terbatas).
- `202612150076_gapfill_public_route_and_indexes.sql` — susulan bagian migration 022
  yang belum ada di VPS: `branch_operational_config.public_order_slug` + indeks
  performa pesanan aktif/pembayaran per shift.
- `202612150077_hr_notification_devices.sql` — token perangkat APK untuk notifikasi
  HR native (disimpan sebagai hash SHA-256; hanya server yang membaca).

Nomor 071–072 sengaja dipesan untuk blok audit lain dan tidak dipakai di sini.

Status produksi 19 Desember 2026: seluruh migration **060–077** terverifikasi aktif
di database VPS (`ggsupply-supabase-zaht9r-db-1`); rincian di
`docs/AUDIT-TOTAL-KESIAPAN-AKHIR-POS-PRO-2026-12-19.md`.

## Migration 078 - disiplin, peringatan otomatis & evaluasi karyawan

- `202612210078_hr_discipline_warnings.sql` - `branch_hr_config.discipline_rules`
  (ambang telat/alpha/lupa clock-out SP1-SP3, pesan & konsekuensi) dan tabel
  `hr_discipline_warnings` (riwayat peringatan, status ACTIVE/ACKNOWLEDGED/
  RESOLVED/REVOKED, siapa & kapan, metrik). Menambah jenis notifikasi HR
  `DISCIPLINE_WARNING`.
- Evaluasi dihitung dari data absensi nyata (attendance_events + izin APPROVED
  + hari kerja); peringatan diterbitkan otomatis bila diaktifkan, masuk lonceng
  HR, dapat dikonfirmasi karyawan, lalu ditindaklanjuti manajemen (selesai /
  cabut akses / putus kerja dengan konfirmasi).
- Panduan: `docs/PANDUAN-MIGRASI-078-DISIPLIN-EVALUASI.md`; audit & desain:
  `docs/AUDIT-DISIPLIN-DAN-TOPPING-POS-2026-12-21.md`.

## Migration 079-080 - append idempoten & integritas sesi absen

- `202612260079_self_order_append_idempotency.sql` - boleh dijalankan sebelum deploy.
- `202612260080_attendance_session_integrity.sql` - WAJIB setelah aplikasi baru live.
- Status: keduanya terpasang di produksi 26 Desember 2026. Rincian:
  `docs/STABILISASI-ABSEN-DAN-APPEND-2026-12-26.md`.

## Migration 081 - meja abu setelah lunas

- `202612260081_disable_table_on_settled.sql` - aman sebelum/sesudah deploy, tidak mengubah status meja saat ini.
- Status: terpasang di produksi 26 Desember 2026. Rincian: `docs/ATURAN-MEJA-QR-PERMANEN-2026-12-26.md`.

## Migration 082 - progres dapur tidak hilang saat bill disimpan ulang

- `202612270082_keep_kitchen_progress_on_resave.sql` - aman sebelum/sesudah deploy, tidak mengubah data lama.
- Status: terpasang di produksi 27 Desember 2026.

## Migration 083 - integritas sebelum dikunci

- `202612280083_audit_integrity.sql` - jalankan **sebelum** deploy server baru; aman untuk server lama, tidak mengubah data lama.
- Status: terpasang di produksi 28 Desember 2026. Rincian: `docs/AUDIT-TOTAL-SEBELUM-KUNCI-2026-12-28.md`.

## Migration 084 - pisah tagihan, bagi metode, gabung bayar

- `202612290084_split_and_joint_payment.sql` - backup dulu, lalu jalankan **sebelum** deploy server baru (server baru membaca `orders.split_table_id`). Aman untuk server lama, tidak mengubah data lama.
- Status: terpasang di produksi 29 Desember 2026. Rincian: `docs/PISAH-GABUNG-BAYAR-DAN-MENU-HABIS-2026-12-29.md`.
