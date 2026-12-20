# Optimasi Presensi & Worksheet — Tahap 2 (20 Desember 2026)

Lanjutan dari audit [AUDIT-TOTAL-KESIAPAN-AKHIR-POS-PRO-2026-12-19.md](AUDIT-TOTAL-KESIAPAN-AKHIR-POS-PRO-2026-12-19.md)
dan commit `816fbb6` (optimasi scroll matriks 60fps + penghalusan workspace).
Tahap ini menyasar sisa biaya render yang masih berulang di panel HR tanpa
mengubah perilaku data atau tampilan yang sudah disepakati.

## Temuan sisa (sebelum tahap 2)

| # | Temuan | Dampak |
|---|---|---|
| 1 | `dateKeyForRecord()` / `clockMinuteInTimeZone()` memanggil `Intl.formatToParts` berulang untuk record yang sama: saat grouping, filter rentang, matriks, detail, dan slip payroll | Alokasi & parsing tanggal berulang tiap kali data/filter berubah |
| 2 | Matriks 1 Bulan + KPI (`staffKpis`) selalu dibangun walau pengguna berada di tab Jadwal Shift / Izin & Kasbon / Payroll | Pekerjaan `O(staff × 31)` terbuang saat tab selain Detail Absen |
| 3 | Kartu staff (`Detail Absen`) memfilter seluruh record tiap staff, menyalin + mengurutkan, lalu `staffKpis.find()` per kartu | `O(staff × records)` + sort per render |
| 4 | `monitoring` memindai `rangeRecords` 3 kali (present, late, lateMinutes) | lintasan berulang atas ribuan record |
| 5 | `evalDay` membuat `new Date(dateKey)` untuk setiap sel (staff × hari) | alokasi tanggal per sel |
| 6 | Detail absen diurutkan ulang setiap render modal | sort berulang saat modal terbuka |
| 7 | Jam `LiveAttendanceClock` membuat formatter `toLocale*` setiap detik | alokasi kecil tapi terus-menerus |
| 8 | Baris worksheet memakai `:hover` juga di perangkat sentuh; `contain` belum mencakup `paint` | sticky-hover saat sentuh & repaint area lebih luas |

## Perubahan

1. **Cache tanggal per record** — `WeakMap<AttendanceRecord, string | number>` untuk
   kunci tanggal & menit clock-in. Record yang sama tidak diformat ulang di
   grouping, filter rentang, matriks, detail, maupun slip payroll.
2. **Matriks/KPI hanya saat tab Detail Absen** — `matrixRows` dan `staffKpis`
   dikosongkan saat tab bukan `HISTORY`; `rangeRecords` juga tidak difilter.
3. **Ringkasan staff satu lintasan** — `staffSummaryById` (jumlah hadir + presensi
   terakhir) dan `kpiByStaffId` (`Map`), menggantikan filter + sort + find di
   setiap kartu staff.
4. **Monitoring satu lintasan** — present/late/lateMinutes dihitung sekali.
5. **Hari-dalam-minggu per tanggal** dihitung sekali per bulan
   (`dayOfWeekByDay`), bukan `new Date()` per sel.
6. **`detailRecords` di-memo** berdasarkan staff/tanggal/data.
7. **Formatter jam di-cache** (`Intl.DateTimeFormat` modul) untuk
   `LiveAttendanceClock`.
8. **CSS worksheet**: `contain: layout style paint` pada `.ui-worksheet-card`,
   dan aturan hover baris dibungkus `@media (hover: hover) and (pointer: fine)`
   agar tidak ada latar “menempel” setelah tap di perangkat sentuh.

## Hasil validasi

| Pemeriksaan | Hasil |
|---|---|
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| Unit test (`node --import tsx --test tests/*.test.ts`) | **69/69 lulus** |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

Tidak ada perubahan skema database, aturan perhitungan, maupun data. Output
matriks, KPI, monitoring, dan slip payroll tetap sama.

## Peluang optimasi berikutnya

- Terapkan pola cache/peta yang sama pada tabel besar lain (`ShiftMonitorView`,
  `InventoryHppView`, `AnalyticsExportView`) bila profiling menunjukkan biaya
  format tanggal yang signifikan.
- Virtualisasi daftar panjang (bila jumlah staff > 100 atau riwayat > 1 bulan
  ditampilkan sekaligus).
- Audit ulang setelah data produksi bertambah untuk memastikan tidak ada
  regresi performa.
