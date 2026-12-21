# Jadwal Absen Otomatis dari Pengaturan Karyawan — 21 Desember 2026

Permintaan: **jadwal absen membaca dari pengaturan karyawan, otomatis menampilkan jadwal shift, dan pada tabel absen muncul di halaman absen karyawan.**

## Sumber jadwal & prioritas

| Prioritas | Sumber | Dipakai untuk |
|---|---|---|
| 1 | **Jadwal Shift per tanggal** — `staff_shift_assignments` (migration 067, HR → Jadwal Shift) | Menang atas segalanya; mendukung rolling lintas cabang, shift pagi/siang, OFF, tukar shift |
| 2 | **Pengaturan Karyawan** — `staff_schedules` mingguan (`workDays`, `shiftStart`, `shiftEnd` dari Manajemen Karyawan) | Fallback otomatis bila tanggal tersebut belum punya assignment |
| 3 | Tidak ada keduanya | Hari libur (L) |

Label shift diturunkan dari jam mulai jika template tidak memberi label:
`<11:00` PAGI · `<15:00` SIANG · `<18:00` SORE · selain itu MALAM.

## Perubahan

### A. Layar absensi karyawan — rencana hari ini otomatis

`src/server/attendanceManagement.ts` (`GET /api/attendance?context=1`):

- `dayPlans` & `assignment` sekarang **fallback ke `staff_schedules`** (weekday hari ini, `effective_date is null`) bila tidak ada `staff_shift_assignments` hari ini.
- Duplikat cabang dihindari: jadwal mingguan yang disalin ke semua cabang ditampilkan sekali (cabang aktif diutamakan).
- Rencana sintetis: `id = legacy-<schedule_id>`, `label = PAGI/SIANG/SORE`, `starts_at/ends_at` dari pengaturan karyawan, status `SCHEDULED`.
- `assignment` untuk layar clock-in juga memakai fallback ini, sehingga "Jadwal 08:00–16:00" dan perhitungan telat konsisten dengan pengaturan karyawan (perhitungan telat event memang sudah memakai `staff_schedules`).

### B. Tabel absen (matriks) menampilkan jadwal shift

`src/components/Attendance/AttendanceHrPanel.tsx`:

- Saat tab **Detail Absen** dibuka, panel memuat `loadSchedule` untuk bulan terpilih dari **semua cabang tempat karyawan menjadi anggota** (gabungan assignment), lalu memetakan per `user_id|work_date`.
- Setiap sel matriks menampilkan **jam shift** kecil di bawah status (`08–16`, `12–20`, `16–22`) — untuk hari yang sudah lewat maupun yang akan datang.
- Tooltip sel menyertakan status + `Shift PAGI 08:00–16:00` (atau `Tidak ada jadwal shift`).
- Hari tanpa assignment tetapi masuk `workDays` pengaturan karyawan → dianggap hari kerja (fallback `shiftStart/shiftEnd`); hari tanpa keduanya → **L**.
- Assignment **OFF** menang atas workDays → hari libur, tidak alpha.
- Fallback pengaturan karyawan **tidak mengubah** arti alpha/upcoming untuk staf yang belum punya jam shift (tetap dihitung hari kerja).
- Legenda matriks diberi keterangan: “angka kecil di bawah sel = jam shift (Jadwal Shift / pengaturan karyawan)”.

### C. Evaluasi KPI/disiplin ikut membaca jadwal per tanggal

`src/utils/hrDiscipline.ts` + `DisciplinePanel`:

- `evaluateStaffDiscipline` menerima `assignments` (067). Bila tanggal punya assignment:
  - `OFF` / `CANCELLED` → tidak dihitung alpha;
  - `SCHEDULED`/`SWAPPED` → dihitung hari kerja terjadwal walau di luar `workDays` mingguan.
- Tanggal tanpa assignment memakai `workDays` pengaturan karyawan (perilaku lama).
- Auto-terbit juga menunggu jadwal bulan terpilih selesai dimuat (`scheduleReady`), selain data absensi bulan penuh — agar KPI/alpha tidak dihitung dari jadwal kosong.
- Panel menampilkan “Memuat jadwal shift bulan ini…” selama proses.

## Tidak ada perubahan skema

Tidak diperlukan migration baru: data sudah tersedia di `staff_shift_assignments` (067), `staff_schedules` (lama), dan `staff_attendance`/`attendance_events`. Migrasi **078** sebelumnya tetap berlaku.

## Cara uji

1. **Pengaturan karyawan**: atur seorang staf dengan hari kerja & jam shift (mis. Senin–Sabtu 08:00–16:00), tanpa membuat assignment di Jadwal Shift.
2. Buka **Absensi** sebagai staf tersebut → “Rencana hari ini” menampilkan `PAGI 08:00–16:00`; jam clock-in memakai jadwal yang sama.
3. Buka **HR Panel → Detail Absen** → baris staf menampilkan jam `08–16` di bawah status untuk hari kerja; hari Minggu tampil `L` tanpa jam.
4. Buat **Jadwal Shift** per tanggal (mis. Selasa 12:00–20:00, Kamis OFF) → matriks hari itu menampilkan `12–20`; Kamis tetap `L` dan tidak dihitung alpha oleh Disiplin & Evaluasi.
5. Uji rolling: jadwalkan staf di cabang B pada tanggal tertentu → panel memuat jadwal semua cabang staf; sel menampilkan jam dari assignment cabang tersebut.

## Validasi

| Cek | Hasil |
|---|---|
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| Unit test | **85/85 lulus** (termasuk 2 test baru: assignment OFF vs workDays & shift di hari libur) |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

## Batasan

- Pengaturan karyawan menyimpan **satu jam shift** untuk semua hari kerjanya; variasi jam per hari memakai **Jadwal Shift per tanggal** (assignment).
- Matriks memuat jadwal semua cabang staf yang dikelola; jika salah satu request cabang gagal, `scheduleReady` tetap false → auto-terbit ditahan (data absensi tetap bisa dilihat).
- Evaluasi bulan lama memakai jadwal bulan itu (dimuat on-demand).
