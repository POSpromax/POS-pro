# Audit HR, UX, dan Sinkronisasi — 15 Desember 2026

## Keputusan cakupan dari pemilik

- Data dan pengelolaan karyawan menjadi satu untuk seluruh cabang dalam tenant:
  identitas, absensi, izin, jadwal lintas lokasi, penggajian, kebijakan HR, dan kasbon.
- Menu, inventori, transaksi, shift kasir, meja, serta konfigurasi operasional tetap
  terikat ke cabang.
- `branch_id` pada catatan HR boleh dipertahankan sebagai lokasi/provenance event,
  tetapi tidak boleh membuat payroll karyawan menjadi payroll terpisah per cabang.

## Audit pekerjaan 15 Desember

Pekerjaan hari ini menambahkan pemantauan absensi gabungan, titik absen lintas cabang,
antrean izin/kasbon lintas cabang, dan perbaikan scroll terminal. Audit menemukan
ketidaksamaan role, zona waktu, dan toleransi telat saat membaca event dari cabang
lain. Matriks juga memakai tanggal UTC dan hanya memasangkan satu clock-in/out per
hari.

Perbaikan lokal pada sesi ini:

1. Rekap absensi memakai role, zona waktu, nama cabang, dan toleransi dari cabang
   asal setiap event.
2. Matriks memakai tanggal lokal cabang, memasangkan beberapa sesi per hari, dan
   menghitung hari hadir unik. Draft payroll tidak mengurangi toleransi telat dua kali.
3. Owner/Super Owner mendapat daftar staf dan cakupan HR seluruh cabang aktif tenant;
   Manager/Admin tetap dibatasi ke cabang yang dikelola.
4. Sinkronisasi HR memperbarui data saat layar kembali aktif; polling HR 90 detik,
   absensi 120 detik, dan daftar staf 180 detik. Polling hanya di konteks HR dan tidak
   membuat subscription per karyawan atau baris.
5. Saat payroll ditandai dibayar, kasbon hanya otomatis ditandai terpotong bila total
   kasbon yang disetujui cocok dengan nilai kasbon pada snapshot final. Ketidakcocokan
   ditampilkan sebagai peringatan.
6. Mode “Semua Cabang” menandai payroll profil ganda dan menjelaskan batas mode
   konsolidasi agar operator tidak mengira finalisasi per outlet adalah payroll tenant.

## Status lanjutan (sesi Claude, 15 Des)

Gap di bawah ditutup dengan pendekatan **cabang HR per tenant** (migration 074,
`tenants.hr_branch_id`), bukan memecah ulang kunci tabel: semua payroll & kebijakan HR
dibaca/ditulis di cabang HR dari cabang mana pun. Lihat
`docs/PANDUAN-MIGRASI-074-PAYROLL-SATU.md`.

## Gap yang masih harus ditutup (catatan awal Codex)

`payroll_profiles`, `payroll_periods`, `payroll_snapshots`, `payroll_adjustments`, dan
`branch_hr_config` masih memakai `branch_id`. UI “Semua Cabang” untuk payroll masih
mode pemantauan; aksi tulis dan finalisasi tetap terikat cabang. Ini belum memenuhi
keputusan payroll dan pengaturan HR tenant-wide.

Tahap berikut harus memakai migration baru **setelah nomor tertinggi yang tersedia
(073)** dan mempertahankan semua tabel/riwayat lama. Rancangan yang diperlukan:

1. Profil payroll unik per `(tenant_id, user_id)` dan kebijakan HR unik per tenant.
2. Periode, snapshot, dan bonus payroll unik per `(tenant_id, period[, user_id])`.
3. Finalisasi menggabungkan seluruh sesi absensi lintas cabang untuk satu karyawan,
   tetapi mempertahankan cabang asal setiap sesi dalam metadata perhitungan.
4. Kasbon dan izin tetap menyimpan cabang pengajuan untuk audit trail, tetapi antrean,
   otorisasi Owner, dan potongan payroll mengikuti ruang HR tenant.
5. Legacy payroll tidak dihapus. Profil ganda antar cabang perlu ditampilkan sebagai
   konflik untuk diselesaikan sebelum payroll tenant pertama difinalisasi; jangan
   memilih nominal secara diam-diam.
6. Endpoint sensitif tetap memvalidasi session, tenant, keanggotaan, dan role. Migrasi
   hanya menambah struktur; tidak mengubah migration yang sudah diterapkan.

## Validasi sesi

- `npm.cmd run lint` — lulus.
- `npm.cmd run build` — lulus.
- `git diff --check` — lulus (peringatan Git hanya menyebut normalisasi LF/CRLF).
- Tidak ada tes transaksi lintas cabang atau aksi production yang dijalankan.
- Folder `.cloudflare/` yang belum terlacak tidak diubah.
