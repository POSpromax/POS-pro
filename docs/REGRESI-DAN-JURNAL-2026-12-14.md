# Catatan Regresi & Perbaikan Rekomendasi Jurnal — 14 Desember 2026

Dokumen ini merangkum pemeriksaan ulang (regression review) atas perubahan
jadwal/absensi multi-lokasi dan perbaikan fitur **Rekomendasi Jurnal** yang
sempat tidak muncul lagi.

## 1. Regresi yang ditemukan dan diperbaiki

| # | Risiko | Penyebab | Perbaikan |
|---|---|---|---|
| 1 | Panel JADWAL SHIFT menarik data berulang-ulang | `load` memakai `onShowToast` dari parent sebagai dependency; callback itu dibuat ulang setiap render App sehingga `useCallback` berganti identitas → efek memicu fetch lagi | Callback disimpan di `useRef`; `load` hanya bergantung pada `branchId` + rentang tanggal |
| 2 | Karyawan salah tekan CLOCK OUT lalu tidak bisa langsung CLOCK IN lagi | Aturan jeda 15 menit berlaku untuk semua sesi, termasuk kembali ke cabang yang sama | Jeda hanya ditegakkan bila `branch_out` berbeda dari cabang tempat clock-in berikutnya |
| 3 | "Total jam hari ini" tidak menghitung sesi yang masih berjalan | Reducer hanya menjumlahkan sesi yang sudah clock-out | Sesi OPEN dihitung sampai waktu sekarang; label "berjalan" tetap ditampilkan |
| 4 | Tab Rekomendasi menampilkan "semua sudah dijurnal" padahal COA belum disiapkan | `RecommendTab` dirender tanpa menunggu COA; rekomendasi memang tidak dimuat saat COA kosong | Tab hanya dirender setelah COA siap; banner "Bagan Akun belum disiapkan" yang tampil |
| 5 | Tombol "Hapus" pada riwayat pengabaian ambigu dan rekomendasi tidak bisa ditemukan lagi | Riwayat yang diarsipkan disembunyikan total dari UI, padahal masih menahan rekomendasi | Riwayat sekarang memuat item arsip (badge "diarsipkan"), tombol berubah menjadi "Arsipkan", dan tersedia "Pulihkan semua" |
| 6 | Daftar rekomendasi kosong tanpa penjelasan | UI tidak membedakan "belum ada transaksi", "sudah dijurnal", dan "diabaikan" | Server mengirim diagnostik (order/biaya/payroll, sumber terjurnal, sumber diabaikan); empty state menjelaskan penyebab + tombol pulihkan |

## 2. Perbaikan Rekomendasi Jurnal

### Akar masalah

Rekomendasi dihitung dari transaksi yang **belum** punya jurnal. Sebuah
rekomendasi disembunyikan bila `source_id`-nya ada di:

- `journal_entries` berstatus `POSTED`, atau
- `journal_recommendation_dismissals` (termasuk yang sudah **diarsipkan**).

Karena pengabaian bersifat permanen sampai dipulihkan, daftar bisa kosong
walaupun ada transaksi — dan sebelumnya arsip tidak terlihat sama sekali di UI,
sehingga tidak ada jalan memulihkannya.

### Yang berubah

1. **Riwayat lengkap** — endpoint rekomendasi mengembalikan item aktif dan
   arsip (batas 200), dengan penanda `archived`.
2. **Pulihkan semua** — tombol di empty state dan di riwayat memulihkan seluruh
   pengabaian (dikirim bergelombang 5 per batch agar server tidak dibanjiri).
3. **Diagnostik** — respons menyertakan `paidOrders`, `expenses`,
   `payrollStaff`, `postedSources`, `dismissedSources`; UI menampilkan ringkasan
   dan membedakan tiga penyebab daftar kosong.
4. **Istilah jelas** — "Arsipkan" menggantikan "Hapus" (rekomendasi tetap
   tertahan, tetapi tetap bisa dipulihkan). Restore menghapus jejak pengabaian
   sehingga rekomendasi dihitung ulang bila sumbernya belum dijurnal.

### Batasan yang disengaja

- Mengarsipkan **tidak** memunculkan rekomendasi (agar tidak menjadi kebisingan
  berulang); pemulihan dilakukan eksplisit lewat "Pulihkan semua".
- Jurnal yang sudah `POSTED` tetap menahan rekomendasi walau baris pengabaian
  dihapus — sesuai prinsip satu sumber kebenaran (`source_id`).

## 3. Verifikasi

- `tsc --noEmit` bersih.
- 50/50 unit test lulus.
- Build produksi sukses.
- `git diff --check` bersih.

## 4. Yang perlu diuji di staging

1. Buka **Akuntansi → Rekomendasi** pada periode yang punya penjualan yang
   belum dijurnal: kartu rekomendasi muncul.
2. Abaikan satu rekomendasi → hilang dari daftar; buka "Riwayat Diabaikan" →
   item tampil; "Pulihkan semua" → muncul lagi.
3. Arsipkan satu item → hilang dari riwayat default; "Pulihkan semua" → muncul
   lagi.
4. Semua transaksi dijurnal → empty state menyebut jumlah sumber terjurnal.
5. Layar absensi: selesaikan satu sesi, langsung clock-in di cabang yang sama →
   diizinkan; pindah cabang < 15 menit → ditolak dengan pesan jeda.
