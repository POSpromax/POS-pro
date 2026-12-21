# Jadwal Shift Auto-Sinkron dari Pengaturan Karyawan — 21 Desember 2026

Permintaan: daftar **nama dan jam** pada **Jadwal Shift** harus terisi otomatis, menampilkan **hari & tanggal**, dan **auto-sinkron dari daftar karyawan**.

## Perilaku baru

Di **HR → Jadwal Shift** (per cabang, per minggu):

1. Setiap sel kosong **otomatis terisi** dari **Pengaturan Karyawan** (`staff_schedules` mingguan):
   - hari yang termasuk `workDays` → label shift (`PAGI`/`SIANG`/`SORE`/`MALAM` dari jam mulai) + jam `shiftStart–shiftEnd`;
   - hari di luar `workDays` → `LIBUR`;
   - staf yang belum punya jam/hari kerja di Pengaturan Karyawan → sel `+` seperti sebelumnya.
2. **Jadwal manual selalu menang.** Assignment per tanggal (`staff_shift_assignments`) yang sudah ada (termasuk OFF manual / hasil tukar shift) tidak tertimpa. Sel otomatis ditandai **garis putus-putus**; sel manual **garis penuh**; ada banner legenda + jumlah karyawan yang terisi otomatis.
3. **Klik sel otomatis** → editor langsung terisi jam & label dari Pengaturan Karyawan. Simpan = membuat assignment manual (override). Jika assignment manual dihapus, sel kembali ke jadwal otomatis.
4. **Header hari + tanggal** kini menampilkan dua baris: `Sen` lalu pill `21 Des`; rentang minggu menampilkan tahun (`21 Des – 27 Des 2026`).
5. **Header tabel sticky** di dalam area scroll (maks. 64vh): saat menggulir daftar nama yang panjang, hari/tanggal kolom tetap terlihat. Kolom nama juga tetap sticky di kiri.
6. **Auto-sinkron:** data dimuat ulang saat tab dibuka, ganti minggu, tombol **Segarkan**, saat jendela kembali aktif (`focus`/`visibilitychange`), dan event `hr:refresh`. Perubahan nama/hari kerja/jam di Pengaturan Karyawan → jadwal mengikuti.
7. Tombol **Segarkan** di header editor untuk memuat ulang daftar karyawan & pengaturan secara manual.

## Teknis

| File | Perubahan |
|---|---|
| `src/server/scheduleManagement.ts` | GET `/api/schedule` kini menyertakan `workDays`, `shiftStart`, `shiftEnd` per staf dari `staff_schedules` (branch aktif, `effective_date is null`) |
| `src/services/scheduleService.ts` | `ScheduleStaff` diperluas: `workDays?`, `shiftStart?`, `shiftEnd?` |
| `src/utils/autoShiftPlan.ts` (baru) | `buildAutoShiftPlan(staff, dateIso)` + `shiftLabelFromStart`; konvensi `workDays` 0=Minggu … 6=Sabtu |
| `src/components/Attendance/ShiftSchedulePanel.tsx` | Sel auto-fill, legenda, editor prefill, kolom hari+tanggal, header sticky, tombol Segarkan, reload saat fokus |
| `tests/autoShiftPlan.test.ts` (baru) | 5 test: hari kerja, hari libur, Minggu=0, pengaturan tidak lengkap, label shift |

**Tidak ada perubahan skema/migrasi.** Data sudah ada di `staff_schedules`; operator payroll/absensi sudah memakai fallback yang sama.

## Konsistensi dengan fitur sebelumnya

- **Matriks absen** (Detail Absen) sudah memakai fallback yang sama (`workDays` + `shiftStart/shiftEnd`) → sel & jadwal tampil sama.
- **Rencana hari ini** di layar absensi juga fallback ke `staff_schedules`.
- **KPI/disiplin** memakai assignment per tanggal, fallback `workDays`.
- **Payroll** memakai jadwal event (assignment → schedule legacy) → jam telat/lembur konsisten.

## Batasan & catatan

- Jadwal otomatis adalah **fallback virtual** (tidak menulis baris assignment). Ini disengaja agar tetap sinkron saat Pengaturan Karyawan diubah. Override manual disimpan sebagai assignment.
- Tukar shift membutuhkan assignment tersimpan: untuk sel yang masih otomatis, klik sel → **Simpan jadwal** dulu (atau buat override manual) sebelum mengajukan tukar shift.
- Pengaturan Karyawan menyimpan satu rentang jam per staf untuk semua hari kerjanya; variasi jam per tanggal memakai override manual di Jadwal Shift.
- Jika `staff_schedules` tidak dapat dibaca, staf tampil tanpa auto-fill (sel `+`), tanpa menggagalkan muat jadwal.

## Validasi

| Cek | Hasil |
|---|---|
| `tests/autoShiftPlan.test.ts` | 5/5 lulus |
| Seluruh unit test | **90/90 lulus** |
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |
