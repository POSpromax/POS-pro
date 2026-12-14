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

## 5. Audit lanjutan (14 Des, sore) — pendapatan tidak muncul & filter pulihkan

### Akar masalah

| # | Masalah | Bukti | Dampak |
|---|---|---|---|
| 1 | Toggle **"Semua Cabang"** hanya memengaruhi laporan/COA; rekomendasi tetap dihitung untuk cabang aktif | `buildRecommendations(branchId, ...)` dipanggil sekali; UI `loadRecommendations(currentBranch.id, period)` tanpa scope | Pendapatan BGR-02 (atau cabang lain) tidak pernah muncul; yang tampil hanya beban cabang aktif |
| 2 | **"Pulihkan semua"** memulihkan seluruh riwayat (hingga 200), termasuk periode lama dan arsip | `for (const item of dismissedHistory) restoreRecommendation(...)` | Satu klik memunculkan rekomendasi bulan-bulan lama; pengguna harus memfilter manual lagi |
| 3 | Mengabaikan/mengarsipkan dari mode gabungan memakai **cabang aktif**, bukan cabang asal rekomendasi | `dismissRecommendation(currentBranch.id, rec)` | Rekomendasi BGR-02 bisa “hilang” karena tertahan di BGR-01 (atau sebaliknya) |
| 4 | Jurnal pada mode gabungan masih dibaca satu cabang | `journal_entries ... .eq('branch_id', branchId)` sementara COA `.in(branchIds)` | Buku besar/jurnal gabungan mencampur saldo semua cabang dengan mutasi satu cabang |
| 5 | Tidak ada penjelasan ketika pendapatan tidak muncul | diagnostik hanya total order/biaya | Tidak bisa membedakan: belum ada order PAID, sudah dijurnal, atau diabaikan |
| 6 | **Batas 1000 baris PostgREST** pada query sumber rekomendasi | `orders`, `journal_entries` (POSTED), `expense_income_records`, dan riwayat pengabaian dibaca tanpa paginasi | Hanya 1000 order/jurnal pertama yang dibaca: penjualan **terbaru** tidak ikut dihitung, dan sumber lama yang sudah dijurnal di luar 1000 baris dianggap belum dijurnal sehingga **rekomendasi lama muncul lagi** |

### Perbaikan

1. Rekomendasi mode **Semua Cabang** dibangun untuk setiap cabang yang dikelola,
   digabung, diberi label cabang (`BGR-01`/`BGR-02`), dan ID-nya unik per cabang.
   Posting, abaikan, dan arsip selalu memakai `rec.branchId` (cabang asal).
2. Jurnal pada mode gabungan membaca `.in('branch_id', branchIds)` — konsisten
   dengan COA.
3. **Pulihkan semua** kini hanya memulihkan pengabaian **periode yang sedang
   dibuka dan yang tidak diarsipkan**. Item arsip/periode lain dipulihkan per
   item lewat Riwayat Diabaikan. Tombol menampilkan jumlah yang akan dipulihkan.
4. Diagnostik per cabang ditambahkan di tab Rekomendasi:
   `order PAID · hari penjualan sudah dijurnal · diabaikan · rekomendasi penjualan aktif · status COA`.
   Bila pendapatan tidak muncul, baris ini menjelaskan penyebabnya.
5. Cabang tanpa COA ditandai merah **“COA belum disiapkan”** — rekomendasi bisa
   dihitung tetapi posting akan gagal sampai COA di-seed untuk cabang itu.
6. **Paginasi penuh** untuk jurnal POSTED, order PAID, beban/pemasukan, dan
   riwayat pengabaian (`fetchAllRecommendationRows`, 1000 baris per halaman).
   Ini memperbaiki dua gejala sekaligus: penjualan terbaru tidak lagi hilang
   karena terpotong, dan rekomendasi lama yang sudah diposting tidak muncul lagi.
7. Diagnostik penjualan dipisah **offline** dan **merchant** (aktif / sudah
   dijurnal / diabaikan per jenis), sehingga “hanya merchant yang muncul”
   langsung terlihat penyebabnya.

### Cara memastikan pendapatan BGR-01/BGR-02

Setelah deploy, buka tab Rekomendasi dan baca baris **Rincian per cabang**.
Arti angkanya:

- **order PAID = 0** → memang belum ada penjualan lunas pada periode itu.
- **penjualan: N hari sudah dijurnal** → rekomendasi pendapatan sudah diposting
  (memang tidak muncul lagi; cek Jurnal Umum).
- **diabaikan > 0** → pernah ditolak; pulihkan dari Riwayat Diabaikan.
- **rekomendasi penjualan aktif > 0** tetapi kartu tidak terlihat → kirim
  screenshot; berarti ada bug tampilan/filter yang perlu ditelusuri.

Query SQL pembanding (ganti UUID cabang bila perlu):

```sql
-- 1) Order per status pada periode
select branch_id, payment_status, count(*) as jumlah, sum(total_amount) as total
from public.orders
where created_at >= '2026-12-01T00:00:00+07'
group by 1, 2 order by 1, 2;

-- 2) Sumber SALES yang sudah dijurnal
select branch_id, source_id, entry_date, status
from public.journal_entries
where source_id like 'SALES:%' and entry_date >= '2026-12-01'
order by entry_date desc;

-- 3) Riwayat pengabaian kedua cabang
select branch_id, source_id, kind, archived_at, dismissed_at
from public.journal_recommendation_dismissals
where branch_id in ('00000000-0000-4000-a000-000000000010','00000000-0000-4000-a000-000000000020')
order by dismissed_at desc;
```

**Batas yang jujur:** angka pendapatan hanya muncul untuk order berstatus
`PAID`. Order self-order yang masih `UNPAID` (belum dibayar di kasir) tidak
menghasilkan rekomendasi pendapatan sampai dibayar — ini disengaja.
