# Audit & Implementasi — Topping Wajib POS + Disiplin/Evaluasi Karyawan

Tanggal: 21 Desember 2026
Status: implementasi selesai, tervalidasi lokal (87 test), **migrasi 078 sudah diterapkan di VPS**, dan perubahan di-commit & di-push.

## 1. Ringkasan

Dua masalah ditangani dalam satu putaran audit:

1. **POS tidak bisa bayar saat saklar Topping ON** — server menolak `POST /api/orders` 400 karena ada grup topping wajib yang belum dipilih. Penyebabnya bukan aturan server salah, tetapi alur kasir tidak membimbing item mana yang kurang: item bisa masuk keranjang saat Topping OFF, atau order lama dimuat setelah aturan wajib aktif. Kasir hanya melihat toast gagal sesaat.
2. **Belum ada sistem disiplin/evaluasi karyawan** — ditambahkan aturan disiplin terkonfigurasi (SP1–SP3), evaluasi KPI otomatis dari data absensi, peringatan otomatis + konfirmasi karyawan, notifikasi, serta tindak lanjut cabut akses / putus kerja yang tetap butuh konfirmasi manajemen.

## 2. POS: Topping wajib & pembayaran

### Akar masalah (terbukti dari kode + error console)

- `src/server/orderManagement.ts` menolak checkout dengan `400` bila `condimentsEnabled` aktif, grup berlaku untuk menu, dan `required/min_select > 0` tetapi grup belum dipilih (pesan lama: `{grup} wajib dipilih` tanpa nama menu).
- Di POS, item bisa tidak punya pilihan topping wajib karena:
  - item ditambahkan saat saklar **Topping OFF**, lalu saklar dinyalakan sebelum Bayar/Simpan; atau
  - order lama dimuat (bisa berisi item tanpa topping wajib) setelah aturan wajib diaktifkan; atau
  - data pilihan topping format lama.
- Sebelumnya tombol **Bayar** langsung membuka `PaymentModal`; 400 baru muncul setelah server menolak. Tidak ada penanda di keranjang dan tidak ada jalur memperbaiki item yang sudah ada.
- Angka **Rp 0** pada modal pembayaran tidak otomatis bug: bisa order dengan diskon 100% (mis. staff eating) — yang memblokir adalah 400 topping wajib. Yang diperbaiki adalah alur validasinya.

### Perbaikan

- Helper bersama **`getMissingRequiredCondiments()`** di `src/utils/condimentUtils.ts` — memakai aturan yang sama dengan server (grup aktif, berlaku untuk menu, required/minSelect). Kini dipakai sebelum Bayar/Simpan.
- Cashier (`src/components/POS/CashierView.tsx`):
  - Banner di keranjang: **“N topping wajib belum dipilih · {nama item}”** + tombol **Lengkapi**.
  - Menekan **Bayar** atau **Simpan** dengan topping kurang tidak lagi mengirim request → membuka modal topping untuk item pertama yang kurang, dalam **mode perbaikan item keranjang** (memperbarui item yang ada, bukan menambah item baru).
  - Setelah disimpan, modal membuka gap berikutnya; bila semua lengkap, aksi yang tadi diminta (**Bayar** → buka PaymentModal; **Simpan** → simpan order) berjalan otomatis.
  - Modal memakai `initialSelectedCondiments` yang **stabil** (useMemo) agar pilihan tidak ter-reset saat render.
  - Menutup modal membatalkan antrean perbaikan (tidak memaksa).
- Server: pesan error diperjelas menjadi **`{grup} wajib dipilih untuk {nama menu}`** sehingga error lain di masa depan langsung menunjuk item.
- Tidak mengubah aturan bisnis: topping wajib tetap wajib saat Topping ON; saklar Topping OFF tetap melewati aturan (perilaku lama).
- Test baru: `tests/condimentPreflight.test.ts` (6 test) — gap terdeteksi, lolos bila terpilih, opsional tidak menghalangi, saklar OFF, multi-item, minSelect > 1.

## 3. Referensi & prinsip disiplin

Acuan yang dipakai:

- **PP No. 35 Tahun 2021, Pasal 52** — surat peringatan diberikan bertahap/berurutan (SP pertama, kedua, ketiga), masing-masing berlaku 6 bulan; SP berikutnya dapat diberikan dalam masa SP berjalan. Sistem ini memakai level berurutan **SP1 → SP2 → SP3** dan menyimpan riwayat per periode.
  - Rujukan diskusi publik: [literasihukum.bphn.go.id](https://literasihukum.bphn.go.id/konsultasi-hukum/30668#1), [Putusan MA](https://putusan3.mahkamahagung.go.id/direktori/download_file/13465cda55c68e96b02a3ddd53bd9e12/pdf/zaefd70016362732c08f313432383034#2).
- **Progressive discipline** (AIHR): verbal → written → final warning → termination; dokumentasi, konsistensi, kesempatan perbaikan, dan evaluasi berbasis data. [aihr.com](https://www.aihr.com/blog/progressive-discipline/#1), [HR attendance policy](https://www.warp.co/blog/hr-attendance-policy#1).
- Prinsip desain: **sistem menghitung & menyarankan; manusia mengonfirmasi tindakan berat**. Akses tidak dicabut / kerja sama tidak diputus otomatis oleh algoritma; manajemen menekan tombol setelah konfirmasi. Semua jejak tersimpan.

> Catatan: ini alat bantu operasional, bukan nasihat hukum. Sebelum PHK/putus kerja, pastikan sesuai Peraturan Perusahaan/PKB, bukti, dan prosedur ketenagakerjaan yang berlaku.

## 4. Desain fitur disiplin & evaluasi

### Aturan (bisa diatur di HR → Disiplin & Evaluasi)

- Saklar: `evaluasi aktif`, `terbitkan otomatis`, `kirim notifikasi`, `wajib konfirmasi karyawan`.
- Empat metrik dengan ambang **SP1/SP2/SP3** (default):
  - Terlambat (kali): 3 / 5 / 8
  - Total menit telat: nonaktif default (60 / 120 / 180)
  - Alpha (hari tidak masuk tanpa izin): 1 / 2 / 3
  - Lupa clock-out (hari lampau ada IN tanpa OUT): 1 / 2 / 3
- Tiga level default:
  - **SP1** — “Anda memiliki {violations} pada periode {periodLabel}…” (pembinaan).
  - **SP2** — peringatan kedua, risiko pencabutan akses.
  - **SP3** — peringatan keras: “Jika terus berulang, akses Anda akan dihapus dan kerja sama akan diputus.” Saran aksi: cabut akses.
- Pesan/konfigurasi dapat diedit (placeholder: `{violations}`, `{periodLabel}`, `{lateCount}`, `{absentCount}`, `{missingClockOut}`, `{lateMinutes}`, `{nama}`).

### Perhitungan (server-of-truth data absensi)

- Sumber: `attendance_events` (via `attendanceRecords` tersinkron) + `leave_requests` APPROVED + `working_days`/`staff.workDays` + `trackingStart` + `joinDate`.
- Telat: jumlah `CLOCK_IN` berstatus LATE/menitLate > 0; total menitnya.
- Alpha: hari kerja tanpa CLOCK_IN, bukan izin APPROVED, sebelum hari ini, setelah tracking/join.
- Lupa clock-out: hari **lampau** dengan CLOCK_IN lebih banyak dari CLOCK_OUT (sesi hari ini yang masih terbuka tidak dihitung).
- KPI skor: `100 − 4×telat − floor(menitTelat/10) − 12×alpha − 6×lupaOut` (0–100); label: Kritis / Perlu Perhatian / Waspada / Cukup / Disiplin Baik.
- Level tertinggi yang memenuhi ambang dipakai untuk peringatan + alasan pemicu (trigger reason) ditampilkan ke manajemen.

### Siklus peringatan

```
Evaluasi bulanan (otomatis saat tab Disiplin dibuka / tombol Segarkan)
  → level & pesan dihitung dari aturan tersimpan
  → ISSUE (idempoten per staff+periode+level) → status ACTIVE
  → notifikasi DISCIPLINE_WARNING (lonceng HR + kotak masuk)
  → karyawan membaca & menekan "Saya mengerti" → ACKNOWLEDGED
  → manajemen: "Tandai selesai" → RESOLVED
       atau "Cabut akses" / "Putus kerja" (konfirmasi) → RESOLVED + catatan
```

- **Cabut akses**: `branch_members.is_active=false` untuk semua cabang tenant milik karyawan.
- **Putus kerja**: sama + `user_profiles.is_active=false`.
- Pengaman server: hanya manajemen; tidak bisa menindak akun sendiri; akun OWNER/SUPER_OWNER/MANAGER/ADMIN tidak dapat dicabut lewat jalur disiplin; periode & user divalidasi; tenant dicek.

### Sinkronisasi & UI/UX

- Tab baru **Disiplin & Evaluasi** (manajer) / **Disiplin Saya** (karyawan) di HR Panel (juga muncul di halaman Payroll karena memakai panel yang sama).
- Banner merah “Anda memiliki N peringatan disiplin aktif” di atas HR Panel + kartu peringatan di tab Disiplin; tombol konfirmasi.
- Lonceng notifikasi HR: jenis `DISCIPLINE_WARNING` membuka tab Disiplin.
- KPI & evaluasi memakai data absensi yang sama dengan matriks (tidak ada input manual yang bisa meloloskan); aturan disimpan di cabang HR (satu per tenant, migration 074) sehingga berlaku lintas cabang/rolling.
- Aturan disimpan lewat `SAVE_HR_CONFIG` (payload `disciplineRules`); riwayat peringatan lewat `hr_discipline_warnings`; notifikasi lewat `hr_notifications`.
- Backward-compatible: bila migration 078 belum diterapkan, GET HR mengembalikan aturan default & tabel belum siap (UI menampilkan peringatan migrasi), fitur lain tetap jalan.

## 5. Perubahan teknis

| File | Perubahan |
|---|---|
| `supabase/migrations/202612210078_hr_discipline_warnings.sql` | Kolom `discipline_rules`, tabel `hr_discipline_warnings`, index unik, RLS, grant, jenis notifikasi `DISCIPLINE_WARNING` |
| `src/utils/hrDiscipline.ts` | Tipe, default, normalisasi, mesin evaluasi & KPI, template pesan |
| `src/server/hrManagement.ts` | GET aturan/peringatan; simpan aturan di SAVE_HR_CONFIG; aksi `ISSUE_DISCIPLINE_WARNING`, `ACKNOWLEDGE_DISCIPLINE_WARNING`, `UPDATE_DISCIPLINE_WARNING` |
| `src/server/hrNotifications.ts` | Jenis notifikasi baru |
| `src/services/hrService.ts` | Tipe `DisciplineRules`, `DisciplineWarning`; fungsi aksi disiplin |
| `src/services/hrNotificationService.ts` | Jenis `DISCIPLINE_WARNING` |
| `src/components/Attendance/DisciplinePanel.tsx` | UI aturan, evaluasi KPI, riwayat, tindak lanjut, konfirmasi karyawan |
| `src/components/Attendance/AttendanceHrPanel.tsx` | Tab Disiplin, banner peringatan, simpan aturan |
| `src/components/Navigation/HrNotificationBell.tsx` | Routing notifikasi ke tab Disiplin |
| `src/utils/condimentUtils.ts` | `getMissingRequiredCondiments` |
| `src/components/POS/CashierView.tsx` | Preflight topping, mode perbaikan item, banner, auto-lanjut Bayar/Simpan |
| `src/server/orderManagement.ts` | Pesan 400 menyebut nama menu |
| `tests/condimentPreflight.test.ts`, `tests/hrDiscipline.test.ts` | 6 + 7 test baru |

## 6. Validasi

| Pemeriksaan | Hasil |
|---|---|
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| Unit test (`tests/*.test.ts`) | **87/87 lulus** (termasuk 13 test baru) |
| `npm.cmd run build` | sukses |
| JSON default migrasi 078 | valid (`JSON.parse`) |

## 7. Batasan & langkah berikutnya

1. **Terapkan migrasi 078** di VPS sebelum memakai tab Disiplin (panduan: [PANDUAN-MIGRASI-078-DISIPLIN-EVALUASI.md](PANDUAN-MIGRASI-078-DISIPLIN-EVALUASI.md)).
2. Evaluasi berjalan saat halaman HR dibuka (otomatis bila `autoWarn`) atau tombol Segarkan — belum berupa cron harian di server. Jika perlu evaluasi tanpa membuka halaman, langkah berikutnya: job cron memanggil RPC evaluasi yang sama.
3. SP1–SP3 di sistem ini adalah **peringatan/evaluasi internal**; masa berlaku 6 bulan (PP 35/2021) belum dihitung otomatis sebagai expiry — riwayat tetap tersimpan, keputusan kedaluwarsa tetap di tangan manajemen.
4. Belum ada alur banding/keberatan karyawan; saat ini hanya konfirmasi baca.
5. Tindakan cabut akses/putus kerja tidak dapat dibatalkan dari UI (bisa dipulihkan lewat data master karyawan / admin). Pastikan konfirmasi.
6. Migrasi 078 sudah diterapkan di VPS pada 21 Desember 2026 (backup: `/root/pos-pro-backup-pre078-20261221.dump`); perubahan kode di-commit & di-push setelah validasi.
