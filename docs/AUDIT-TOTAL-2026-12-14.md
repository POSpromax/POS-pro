# Audit Total POS-Pro + Pembagian Kerja Tim

**Tanggal:** 14 Desember 2026
**Lingkup:** seluruh menu & fitur aplikasi `apps/pos-pro` (POS Kasir, KDS, Shift, Meja/QR,
Self-Order, Inventori/Menu/Resep, Analitik, Akuntansi, Absensi/HR, Settings, Auth/API/RLS)
ditambah schema database dan responsive mobile portrait.
**Metode:** 8 agen audit paralel, read-only, setiap temuan wajib berbukti `file:line` atau
`migration:line`. Tidak ada data produksi yang diubah. Total **46 temuan**: 1 P0, 29 P1,
16 P2. Hasil mentah per domain disimpan di sesi; dokumen ini adalah sintesis + rencana kerja.

---

## 1. Ringkasan eksekutif

Fondasi transaksi POS-Pro lebih kuat daripada yang terlihat: `checkout_order` atomik,
satu baris `payments` per order, `finalize_order_payment` dengan lock + idempoten, void
mengembalikan stok, meja dilepas saat PAID, self-order memaksa harga/diskon/pajak di
server, dan jurnal double-entry selalu balance. **Masalah terbesar bukan penagihan dobel,
melainkan angka yang tidak bisa dipercaya dan fitur HR yang belum ada.**

Tiga akar masalah lintas domain:

1. **Angka berbeda antar layar** — definisi omset/bersih/struk berbeda di Laporan, Shift,
   Z-Report; PB1 dihitung sebagai pendapatan; laporan konsolidasi mencampur cakupan
   (saldo awal semua cabang + mutasi satu cabang); laporan terpotong diam-diam (bucket jam
   07–22, `.limit(1000)`).
2. **Kegagalan senyap pada notifikasi & cetak** — setelah pindah tab, `isFirstLoad`
   membuat self-order masuk tanpa bunyi/tiket; add-on saat COOKING mencetak ulang seluruh
   tiket; mute KDS tidak persist.
3. **HR belum memenuhi kebutuhan operasional** — jadwal satu jam untuk semua hari, tidak
   ada tukar shift, geofence hanya satu titik, kasbon/izin hanya bisa dari panel manajer,
   dan **P0: izin UNPAID serta alpha tetap dibayar penuh**.

### Jawaban atas permintaan pemilik

| Permintaan | Status sekarang | Yang dibutuhkan |
|---|---|---|
| Jam kerja berbeda tiap hari per karyawan | **Tidak bisa** — satu `starts_at`/`ends_at` disalin ke semua `weekday` | `staff_shift_patterns` + `staff_shift_assignments` per tanggal, editor grid |
| Tukar titik shift | **Tidak ada** — `effective_date` tidak pernah ditulis & dikecualikan saat clock-in | `shift_swap_requests` + RPC tukar atomik + UI karyawan/manajer |
| Pemetaan titik absen (banyak titik, per karyawan) | **Tidak ada** — satu lat/lng + radius di config tenant/cabang | `attendance_locations` + `staff_attendance_locations`, validasi titik terdekat |
| Kasbon & izin lewat sistem + bukti | **Sebagian** — hanya manajer yang mencatat; bukti opsional; self-approval lolos; kasbon bisa tak terpotong | Formulir karyawan, bukti wajib, approval berjenjang, tautan kasbon→snapshot payroll |
| Tidak masuk: pilih alasan + lampirkan bukti | **Tidak ada** alur khusus (alpha hanya label turunan) | `absence_reports` / `leave_requests.request_kind='ABSENCE'` + bukti wajib |
| Mobile portrait | **Rusak** — shell `100vh` + `overflow-hidden`, FAB menutupi CTA, header ±790px di jendela ±230px, antrean `hidden lg:flex` | Shell `100dvh` + safe-area, bottom nav, header 2 baris, antrean sebagai sheet, tabel→kartu |

---

## 2. Register temuan prioritas

### P0 — uang

| # | Temuan | Bukti | Dampak |
|---|---|---|---|
| P0-1 | Izin UNPAID & alpha tidak memotong gaji; flag `paid` hanya dikirim ke UI | `src/server/hrManagement.ts:463-476,550-585`; `branch_hr_config.leave_reasons` | Gaji dibayar penuh untuk hari tidak hadir; kebocoran sistematis |

### P1 — fitur inti/data (ringkas per domain)

**HR & Absensi** (`src/components/Attendance/*`, `src/server/hrManagement.ts`, `attendanceManagement.ts`)
- Jadwal per hari tidak mungkin + DELETE jadwal lintas cabang menghapus jadwal cabang lain
  (`staffManagement.ts:70-93`).
- Tukar shift tidak ada; `effective_date` mati (`attendanceManagement.ts:246`).
- Geofence tunggal, radius bisa 5 km; policy DB mengizinkan MANAGER/ADMIN mengubahnya
  (`SettingsView.tsx:1685,1664-1704`).
- Self-approval izin & kasbon lolos (`hrManagement.ts:307-334`); tidak ada audit trail.
- Kasbon tidak bisa diajukan karyawan, tanpa bukti, dan `MARK_PAYROLL_PAID` menandai PAID
  kasbon yang belum tentu masuk snapshot (`hrManagement.ts:638-639`).
- Bukti SICK opsional; "tidak masuk" tidak punya alasan/bukti tersimpan.
- Koreksi absen (lupa clock-out) tidak ada; riwayat dibatasi 30 hari/500 baris sehingga
  matriks menampilkan Alpha palsu.

**Mobile/Responsif** (`App.tsx`, `Sidebar.tsx`, `HeaderBar.tsx`, `CashierView.tsx`, `KitchenDisplayView.tsx`, `TableManagementView.tsx`)
- Shell `h-screen w-screen overflow-hidden` (bukan `dvh`) → tepi bawah di belakang toolbar mobile.
- FAB quick-access `z-[80]` menimpa modal `z-50`/`z-[70]`, termasuk tombol Bayar & Tutup.
- Header POS memuat ±790px kontrol dalam `overflow-x-auto` tanpa indikator.
- Panel Antrian POS `hidden lg:flex`; toolbar KDS `hidden md:flex` → fungsi hilang di HP.
- Keranjang `min-h-[54vh]` menyisakan ±210px untuk grid menu; tipografi 7–11px dan target
  sentuh 20–24px; baris URL QR menyusut jadi ±70px.

**Kasir/Shift** (`CashierView.tsx`, `ShiftMonitorView.tsx`, `orderManagement.ts`)
- "Simpan" mengosongkan keranjang sebelum simpan async selesai → input hilang saat gagal.
- Bayar order baru tidak memvalidasi shift aktif di server (berbeda dari jalur PAY).
- Tutup shift dengan kolom fisik kosong mengirim `actualCash: 0` → selisih sebesar isi laci.
- Snapshot shift basi membuat "Kas Seharusnya" salah setelah kas masuk/keluar.
- Tagihan belum lunas tercetak seperti struk lunas (METODE TUNAI); reprint tak terjangkau di HP.

**KDS/Printer** (`App.tsx`, `orderService.ts`, `KitchenDisplayView.tsx`, `bluetoothPrinter.ts`)
- `isFirstLoad` tidak pernah direset pada sync inkremental → suara & auto-print mati
  permanen setelah pindah tab.
- Add-on saat COOKING: trigger memaksa `status='NEW'`, deteksi add-on memakai
  `kitchen_status='DONE'` → cetak ulang penuh tanpa penanda TAMBAHAN, progres mundur.
- Broadcast `order_items` membawa id item, klien membacanya sebagai id order → refetch
  ±300KB setiap aksi status tiket ≥8 item.
- Mute KDS tidak persist; satu toggle untuk chime+alarm; alarm berbunyi ulang tiap mount.

**Self-order** (`SelfOrderLandingPage.tsx`, `publicSelfOrderStatus.ts`, `orderManagement.ts`)
- `activeOrderId` diekspos di snapshot publik + GET order tanpa sesi → detail tamu lain terbaca.
- Retry tidak idempoten (`clientRequestId` baru tiap kirim) → order "gagal" padahal masuk;
  `append_self_order_items` tanpa kunci idempotensi → item dobel.
- Meja & reservasi stok terkunci tanpa kedaluwarsa oleh self-order UNPAID yang ditinggalkan.
- Token sesi meja di `localStorage` (melanggar kontrak storage); `shift_id='shift-self'`.
- Lembar condiment tanpa focus trap/ESC.

**Inventori/Menu** (`InventoryHppView.tsx`, `menuStock.ts`, `catalogService.ts`, `stockLedgerService.ts`)
- Simpan menu mengirim `stock_count` turunan (sudah dikurangi reservasi) → stok terpotong
  permanen / menu habis berubah 100.
- Satuan resep tidak divalidasi/dikonversi → resep 50 gram pada bahan kg memotong 50 kg.
- Opname Masuk/Keluar memakai saldo absolut dari layar (bukan delta RPC) → penjualan
  terminal lain hilang; dua perangkat bisa menggandakan selisih.
- Resep parsial dianggap siap; bahan custom dihapus massal karena key `rawMaterialId: ''`.

**Laporan/Akuntansi** (`accountingManagement.ts`, `AnalyticsExportView.tsx`, `ShiftMonitorView.tsx`)
- Konsolidasi: COA & saldo awal semua cabang, mutasi jurnal hanya satu cabang.
- PB1 masuk pendapatan; `2-1200 Utang Pajak` tidak dipakai → laba overstated, utang pajak hilang.
- Definisi omset/bersih/struk beda antara Laporan, Shift, Z-Report.
- Grafik jam hanya 07–22; jurnal `.limit(1000)` tanpa paging; CSV memuat order belum bayar/void.

**Settings/Keamanan/Skema**
- Matriks Hak Akses hidup di localStorage, tidak dibaca server/RLS → owner mengira membatasi
  organisasi padahal per-browser.
- PIN tidak unik & tidak membuktikan identitas; `trusted_devices` tidak diverifikasi;
  `verify_staff_pin` `limit 1` tanpa ORDER BY; rate limit hanya in-memory di `server.ts`.
- PII staf (NIK/KTP/alamat) terbaca semua staf satu tenant via PostgREST.
- UX Settings: satu tombol simpan lintas domain, validasi di akhir, draft hilang saat ganti cabang.

**Status skema database (diverifikasi read-only ke produksi `db-pos.ggsupply.id`)**
- Produksi **lengkap sampai migration `066`**; tidak ada objek hilang.
- `.env` repo menunjuk database lama (`ddowusdxpbqoqrjfhmcl`) yang tertinggal 4 migration
  (`060` kolom token, `061`, `065`, `066`) — jangan dipakai untuk uji HR/self-order.

---

## 3. Peta menu & status

| Menu | Status | Catatan utama |
|---|---|---|
| Login PIN / portal | ⚠️ | PIN tidak unik, rate limit per-proses, PII terbuka |
| POS Kasir | ⚠️ | Inti transaksi sehat; simpan-async, shift klien, reprint HP |
| KDS | ⚠️ | Status & cetak condiment sehat; notifikasi/auto-print bisa mati senyap |
| Shift & Monitor | ⚠️ | Angka tutup shift & snapshot tidak konsisten |
| Meja & QR | ⚠️ | URL QR rusak di HP; self-order UNPAID bisa mengunci meja |
| Self-Order pelanggan | ⚠️ | Harga aman; privasi snapshot, idempotensi, expiry |
| Inventori & Menu | ⚠️ | Ledger sehat; stock_count turunan & satuan resep merusak HPP |
| Analitik/Laporan | ⚠️ | Definisi angka beda; konsolidasi & truncation |
| Akuntansi | ⚠️ | Balance, tetapi pajak & konsolidasi salah |
| Absensi (terminal) | ⚠️ | Clock-in sehat; tidak ada izin/tidak-masuk/kasbon dari karyawan |
| HR Panel (riwayat/izin/payroll) | ⚠️ | Payroll P0; self-approval; jadwal & titik absen belum ada |
| Settings (9 tab) | ⚠️ | Menyimpan lintas domain; beberapa klaim UI belum benar |
| Super Owner Dashboard | ⚠️ | Order tanpa branch dihitung dobel; nama cabang hardcode |
| Merchant Open Platform | ✅/⚠️ | Skema & HMAC sehat; panel bergantung migrasi 061/065 |

---

## 4. Pembagian kerja tim

**Aturan main (wajib):** satu workstream = satu pemilik file. File bersama (`App.tsx`,
`SettingsView.tsx`, `AttendanceHrPanel.tsx`, `server.ts`, `types/pos.ts`) hanya boleh
diedit satu workstream per sprint; sisanya memakai modul baru. Migration dinomori dari
**067** dengan blok yang dipesan di bawah. Setiap workstream wajib: `npm run lint`,
`node --import tsx --test tests/*.test.ts`, `npm run build`, dan bukti visual/uji alur.
Commit kecil per langkah, push ke `feat/pos-pro-realtime-open-platform`, merge ke `main`
hanya setelah verifikasi.

### Sprint 1 — blocker & uang (mulai sekarang)

**WS-A · Jadwal per hari + tukar shift** (L, ±5 hari) — *pemilik: Tim HR-Core*
- Migration **067**: `branch_shift_templates`, `staff_shift_patterns`,
  `staff_shift_assignments`, `shift_swap_requests`, unique parsial + RPC `approve_shift_swap`.
- Server: `src/server/scheduleManagement.ts` baru; resolusi jadwal `assignment → pattern`
  di `attendanceManagement.ts` & `hrManagement.ts`; perbaiki `replaceSchedules` (sudah
  diperbaiki parsial: DELETE kini ber-scope `branch_id`).
- UI: tab **JADWAL** di `AttendanceHrPanel` (grid 7 hari per karyawan, override tanggal,
  tombol "Terapkan minggu berikutnya"), tombol "Tukar Shift" di terminal absensi.
- Terima: karyawan Senin 08–16 & Selasa 12–20 tersimpan; tukar shift disetujui mengubah
  penilaian telat/lembur hari itu; jadwal cabang lain tidak terhapus.

**WS-B · Payroll sadar-kehadiran (P0)** (M, ±3 hari) — *pemilik: Tim HR-Payroll*
- Migration **068**: `branch_hr_config.absence_policy`, kolom
  `payroll_snapshots.absent_days/unpaid_leave_days/absence_deduction`.
- Server: hitung alpha (hari kerja terjadwal tanpa CLOCK_IN & tanpa izin) + UNPAID dari
  `leave_requests` APPROVED; masukkan ke `total_deduction`; satukan sumber grace telat.
- UI: rincian potongan di slip + teks WhatsApp slip.
- Terima: 10 hari UNPAID/alpha mengurangi gaji sesuai kebijakan; slip menampilkan rincian.

**WS-C · Mobile portrait shell** (M, ±3 hari) — *pemilik: Tim Mobile-UX*
- `100dvh` + safe-area (sudah diperbaiki di shell/loading), bottom navigation 5 item,
  header POS 2 baris, antrean POS & keranjang sebagai bottom-sheet, toolbar KDS ringkas
  <md, tabel→kartu, token touch 44px, tipografi minimum 12px.
- Terima: 390×844 tanpa scroll horizontal, tombol Bayar/Tutup tidak tertimpa, semua menu
  terjangkau tanpa scroll header.

### Sprint 2 — kehadiran mandiri & titik absen

**WS-D · Titik absen multi-lokasi + pemetaan karyawan** (L, ±4 hari) — Migration **069**:
`attendance_locations`, `staff_attendance_locations`, `attendance_events.location_id`;
validasi titik terdekat dari himpunan yang dipetakan; radius ≤300 m di server; audit event.
UI Settings: daftar titik + peta + centang per karyawan.

**WS-E · Izin / tidak-masuk / kasbon lewat sistem** (M, ±4 hari) — Migration **070**:
`leave_requests.request_kind/reason_code/proof_required`, `absence_reports` (atau padanan),
`staff_advances.attachment_*`, `requested_by`, `payroll_period_id`,
`payroll_snapshot_advances`. Server: bukti wajib, reviewer≠pemohon, rank approver,
tolak periode PAID/LOCKED, `MARK_PAYROLL_PAID` hanya kasbon ter-link. UI karyawan:
tombol "Saya tidak masuk" + chip alasan + unggah bukti; "Ajukan Kasbon"; antrean
persetujuan terpadu + preview bukti + badge jumlah.

### Sprint 3 — keandalan operasional

**WS-F · Notifikasi & cetak** (M) — reset `isFirstLoad`, gate per order, penanda TAMBAHAN
berbasis delta, payload broadcast `order_items`→`order_id`, mute KDS persist, retry cetak.

**WS-G · Kasir & shift** (M) — `await` simpan hold, validasi shift aktif di `checkout_order`,
`actualCash` kosong = null + konfirmasi, hitung kas tutup shift dari ledger, mode TAGIHAN
vs STRUK, reprint di <lg.

**WS-H · Integritas stok/HPP** (M) — jangan kirim `stock_count` turunan, satuan resep
terkunci + konversi, opname via delta/RPC dengan lock, identitas baris custom per-index,
gate "resep lengkap"; transfer antar cabang (migration **071**).

### Sprint 4 — laporan & keamanan

**WS-I · Satu sumber angka penjualan** (M) — util `summarizeSales()`, konsolidasi
`.in('branch_id')`, pajak ke `2-1200`, bucket jam 0–23, paginasi jurnal, export Blob+escape.

**WS-J · Auth, izin, privasi** (M–L) — Migration **072**: PIN unik parsial + `order by` di
`verify_staff_pin`, `role_permissions` per tenant ditegakkan server/RLS, PII staf ke
tabel/view terbatas, rate limit DB (bukan in-memory), filter role di Settings.

**Dependensi:** WS-B butuh WS-A (assignment hari kerja) → boleh paralel dengan data uji;
WS-E butuh WS-D untuk lokasi bukti; WS-F/G/H paralel; WS-I/J terakhir.

---

## 5. Yang sudah dikerjakan pada sesi ini (quick wins terverifikasi)

| # | Perbaikan | File |
|---|---|---|
| 1 | Tolak self-approval izin & kasbon (pemisahan tugas) | `src/server/hrManagement.ts` |
| 2 | Izin SICK wajib bukti (server + UI menandai "wajib") | `hrManagement.ts`, `AttendanceHrPanel.tsx` |
| 3 | Kasbon menolak bulan potong yang sudah PAID/LOCKED | `hrManagement.ts` |
| 4 | Simpan jadwal tidak lagi menghapus jadwal cabang lain | `staffManagement.ts` |
| 5 | Shell `100dvh` + `w-full` (root, loading, self-order) | `src/App.tsx` |
| 6 | FAB quick-access disembunyikan saat modal terbuka (tidak menutupi Bayar/Tutup) | `Sidebar.tsx`, `App.tsx` |
| 7 | **Fondasi WS-A**: migration 067 `branch_shift_templates` + `staff_shift_assignments` (per tanggal & per cabang) + `shift_swap_requests` + RPC `approve_shift_swap`; API `/api/schedule`; tab **JADWAL SHIFT** di panel HR (grid 7 hari, template PAGI/SIANG/SORE, jam manual, libur, antrean persetujuan tukar) | `supabase/migrations/202612140067_*`, `src/server/scheduleManagement.ts`, `src/services/scheduleService.ts`, `src/components/Attendance/ShiftSchedulePanel.tsx`, `server.ts`, `api/schedule.ts` |
| 8 | Absensi mendahulukan jadwal bertanggal (assignment) sebelum pola mingguan; `attendance_events.assignment_id` menyimpan dasar penilaian telat | `src/server/attendanceManagement.ts` |
| 9 | **Fondasi WS-D**: migration 068 `attendance_locations` (banyak titik per cabang, radius/akurasi sendiri), `staff_attendance_locations` (pemetaan per karyawan), `attendance_sessions` (satu sesi OPEN per karyawan yang menghubungkan CLOCK_IN cabang A dengan CLOCK_OUT cabang B), `attendance_events.location_id/session_id`; pemilihan titik + banner sesi lintas cabang di layar absensi; `/api/attendance?context=1` | `supabase/migrations/202612140068_*`, `src/server/attendanceManagement.ts`, `src/services/attendanceService.ts`, `src/components/Attendance/AttendanceView.tsx`, `src/types/pos.ts` |

Verifikasi: `tsc --noEmit` bersih, **50/50 unit test lulus**, build produksi sukses,
`git diff --check` bersih.

**Status WS-A:** inti selesai (skema + API + editor manajer). Sisa: tampilan
"Jadwal Saya" + formulir tukar shift untuk karyawan di terminal absensi, dan
tidak ada batas rolling antar-**tenant** berbeda — model sekarang mendukung
rolling antar-**cabang dalam satu tenant** (keanggotaan `branch_members`),
karena `user_profiles.tenant_id` tunggal dan RLS berakar pada tenant. Rolling
lintas tenant butuh tabel keanggotaan lintas tenant + penyesuaian RLS/auth
(workstream terpisah).

---

## 6. Catatan eksekusi

- Migration berikutnya: **067**. Blok yang dipesan: 067–068 (Sprint 1), 069–070 (Sprint 2),
  071 (Sprint 3), 072 (Sprint 4). Jangan menulis ulang migration yang sudah diterapkan.
- Deploy: push `main` → Dokploy (auto-deploy sekarang berjalan; verifikasi
  `Last-Modified` `https://pos.ggsupply.id`). Migration produksi dijalankan manual lewat
  SQL editor/CLI sebelum deploy fitur yang bergantung padanya.
- Database produksi sudah sampai `066`; jangan menjalankan migration ke `.env` lama.
- Audit ini tidak mengubah data produksi. Angka & perilaku runtime yang ditandai
  "perlu verifikasi" harus diuji di staging sebelum rilis.
