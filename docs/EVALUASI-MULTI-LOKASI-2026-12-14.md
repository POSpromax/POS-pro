# Evaluasi & Optimasi Aturan Kerja Multi-Lokasi

**Tanggal:** 14 Desember 2026
**Konteks:** sebagian karyawan bekerja di 3 tempat dalam sehari — pagi di outlet 2,
siang/sore pindah ke outlet 1. Jadwal, absensi, dan penggajian harus konsisten
dengan pola ini tanpa membuka celah jadwal tumpang-tindih atau absensi ganda.

---

## 1. Aturan yang berlaku setelah implementasi

| Aturan | Nilai bawaan | Diatur di | Ditegakkan oleh |
|---|---|---|---|
| Satu shift per karyawan per cabang per tanggal | — | `staff_shift_assignments` (unique) | Database |
| Boleh dijadwalkan di beberapa cabang pada hari yang sama | aktif | `schedule_rules.crossBranchEnabled` | Server jadwal |
| Jadwal antar-cabang tidak boleh tumpang-tindih | wajib | — | Server jadwal |
| Jeda minimum pindah lokasi | 15 menit | `schedule_rules.minGapMinutes` | Server jadwal + absensi |
| Maksimum sesi kerja per hari | 4 sesi | `schedule_rules.maxSessionsPerDay` | Server jadwal + absensi |
| Maksimum jam kerja per hari | 14 jam | `schedule_rules.maxHoursPerDay` | Server jadwal + absensi |
| Satu sesi absensi terbuka per karyawan | wajib | unique index `attendance_sessions` | Database |
| Clock-out boleh di cabang berbeda | aktif | — | Server absensi |
| Sesi terhubung ke jadwal hari itu | otomatis | `attendance_sessions.assignment_id` | Server absensi |

### Alur harian 3 lokasi

```
07.45  clock-in  Outlet 2 (titik "Pintu Depan")     → sesi #1 OPEN
12.00  clock-out Outlet 2                            → sesi #1 CLOSED (4j15m)
12.20  clock-in  Outlet 1 (titik "Dapur")            → sesi #2 OPEN   (jeda 20 mnt ≥ 15)
17.00  clock-out Outlet 1                            → sesi #2 CLOSED (4j40m)
18.00  clock-in  Outlet 3 (titik "Gudang")           → sesi #3 OPEN
21.00  clock-out Outlet 3                            → sesi #3 CLOSED
```

Layar absensi menampilkan **Rencana hari ini · 3 lokasi** (dari jadwal) dan
**Sesi hari ini** (IN–OUT per cabang + total jam), sehingga karyawan tahu harus
ke mana dan berapa jam yang sudah tercatat.

---

## 2. Evaluasi gap yang tersisa

### 2.1 Payroll masih per cabang (penting)

`FINALIZE_PAYROLL_PERIOD` membaca `attendance_events` dengan
`.eq('branch_id', payload.branchId)` (`src/server/hrManagement.ts:499-506`).
Konsekuensi untuk karyawan 3 lokasi:

- Jam kerja & lembur hanya dihitung dari cabang tempat payroll difinalisasi.
- Karyawan dengan profil payroll di beberapa cabang bisa dihitung dua kali
  (lembur per sesi) atau tidak dihitung sama sekali di cabang lain.
- Denda telat dihitung per event CLOCK_IN yang punya `schedule_id`; sesi yang
  terhubung ke `assignment_id` belum dipakai payroll (baru dipakai konteks
  absensi). Perlu satu sumber: assignment → sesi → menit telat.

**Keputusan yang harus diambil pemilik** (salah satu):

1. **Payroll per tenant (disarankan):** satu payroll bulanan per karyawan,
   agregasi semua sesi lintas cabang, alokasi biaya per cabang hanya untuk
   laporan. Butuh kolom `payroll_profiles.tenant_id` + perubahan finalisasi.
2. **Payroll per cabang dengan transfer:** gaji dihitung di cabang utama,
   jam di cabang lain dikirim sebagai "biaya antar-cabang". Butuh tabel
   `inter_branch_labor_charges`.
3. **Gaji flat per karyawan:** jam lintas cabang hanya untuk kehadiran/lembur,
   bukan dasar gaji. Paling sederhana, tapi lembur lintas cabang tetap perlu
   agregasi.

Sampai keputusan diambil, payroll multi-cabang **jangan dipakai untuk
memotong/menambah gaji** karena angkanya belum lengkap.

### 2.2 Laporan HR masih per cabang

Matriks kehadiran di panel HR memuat satu cabang. Karyawan 3 lokasi muncul
terpotong di beberapa cabang. Perlu laporan harian konsolidasi per karyawan
(total sesi, total jam, lokasi) — disarankan menjadi bagian WS-E.

### 2.3 Belum ada UI kelola titik absen

Titik absen per cabang sudah ada (migration 068) dan otomatis terisi "Titik
Utama" dari koordinat lama. Menambah titik kedua (pintu belakang, gudang) masih
lewat SQL. UI peta + radius + centang per karyawan masuk sisa WS-D.

### 2.4 Lintas tenant berbeda belum didukung

Semua aturan di atas berlaku untuk **rolling antar-cabang dalam satu tenant**
(keanggotaan `branch_members`). Karyawan yang benar-benar bekerja di dua
**tenant** berbeda (mis. dua perusahaan) belum bisa: `user_profiles.tenant_id`
tunggal, RLS berakar tenant, dan sesi absensi menyimpan satu `tenant_id`.
Ini butuh model keanggotaan lintas tenant + penyesuaian auth/RLS — workstream
tersendiri, bukan sekadar perubahan jadwal.

### 2.5 Jeda & istirahat

Aturan jeda 15 menit mencegah perpindahan mustahil, tetapi belum membedakan
"pindah lokasi" dan "istirahat". Jika nanti perlu aturan istirahat minimum
(mis. 30 menit setelah 4 jam), tambahkan `minBreakMinutes` di `schedule_rules`
dan validasi di server absensi.

---

## 3. Optimasi UI/UX yang sudah diterapkan

1. **Timeline rencana harian** di layar absensi: daftar lokasi + jam, cabang
   tempat karyawan berdiri ditandai "· di sini".
2. **Timeline sesi hari ini** + total jam (mis. "Total 8j 35m"), termasuk sesi
   yang masih berjalan.
3. **Banner sesi lintas cabang**: "Masih tercatat masuk di Outlet 2 pukul
   07.45 — clock-out di cabang ini akan menutup sesi lintas cabang."
4. **Pemilihan titik absen** per cabang sebelum verifikasi GPS.
5. **Validasi server** yang memberi pesan spesifik: tumpang-tindih jadwal
   (cabang + jam), jeda kurang, batas sesi/hari, batas jam/hari.
6. **Konfigurasi aturan** di `branch_hr_config.schedule_rules` (dapat diubah
   per outlet tanpa deploy).

---

## 4. Status implementasi

| Komponen | Status |
|---|---|
| Jadwal per tanggal + multi-cabang | ✅ migration 067 |
| Titik absen per cabang + sesi lintas cabang | ✅ migration 068 |
| Aturan jeda/sesi/jam + evaluasi tumpang-tindih | ✅ migration 069 + server |
| Timeline rencana & sesi harian di layar absensi | ✅ |
| UI kelola titik absen (tambah/edit) | ⏳ sisa WS-D |
| Konsolidasi laporan HR lintas cabang | ⏳ WS-E |
| Payroll agregasi lintas cabang | ⏳ menunggu keputusan pemilik (bagian 2.1) |

**Migrasi yang perlu dijalankan sebelum fitur dipakai:** `067`, `068`, `069`.
