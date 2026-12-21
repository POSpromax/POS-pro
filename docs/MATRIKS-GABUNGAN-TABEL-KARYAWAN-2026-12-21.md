# Matriks Absen Gabungan + Tabel Pengaturan Karyawan — 21 Desember 2026

Kelanjutan permintaan pemilik:
1. Matriks absen bisa **digabung untuk semua cabang/outlet** dan ditandai **lokasi cabang** karyawan pada hari itu.
2. **Pengaturan karyawan** lebih mudah: jam shift, hari kerja, dan status bisa diatur **langsung di tabel**.

## 1. Matriks absen gabungan semua cabang

`src/components/Attendance/AttendanceHrPanel.tsx`:

- Matriks **default menampilkan gabungan semua cabang** (semua staf yang boleh dilihat aktor; owner = seluruh tenant). Judul: *Worksheet Matriks 1 Bulan · Gabungan Semua Cabang*.
- **Filter cabang opsional** di header matriks: `Semua Cabang (gabungan)` atau satu cabang. Filter mencocokkan keanggotaan staf, assignment bulan itu, dan absensi aktual.
- **Penanda lokasi di setiap sel**, dua baris kecil di bawah status:
  1. **kode cabang** — lokasi jadwal/absensi (mis. `BGR-01`, atau `BGR-01+BGR-02` bila rolling dua cabang; `+N` bila lebih);
  2. **jam shift** (mis. `08–16`).
- Sumber lokasi:
  - **Absensi aktual** (clock-in/out) lebih diutamakan → “Hadir di …” di tooltip;
  - bila belum ada absensi → **lokasi assignment** (Jadwal Shift per tanggal);
  - bila hanya fallback pengaturan karyawan → cabang keanggotaan staf (cabang aktif/anggota).
- Tooltip sel: `Status · Jadwal: BGR-01 PAGI 08:00–16:00 · Hadir di BGR-01 · klik untuk detail & selfie`.
- Jadwal dimuat dari **semua cabang tempat staf menjadi anggota** (gabungan `loadSchedule` per cabang); assignment cabang lain ikut tampil di matriks.
- Legenda diperbarui: “baris kecil di bawah status: kode cabang (lokasi jadwal/absen) lalu jam shift”.

## 2. Tabel Pengaturan Karyawan (inline)

`src/components/Settings/SettingsView.tsx` — tab **Karyawan & Shift**:

- Ditambahkan **Tabel Pengaturan Karyawan** di atas daftar kartu:
  - Kolom: **Karyawan** (nama + role), **Outlet** (kode cabang keanggotaan), **Mulai shift**, **Selesai shift**, **Hari kerja** (tombol Sen–Min), **Status** (Aktif/Nonaktif), **Aksi** (Simpan / Detail).
  - Edit langsung di baris → baris berubah kuning (belum disimpan) → **Simpan** per baris atau **Simpan semua**.
  - Validasi: jam harus lengkap, minimal satu hari kerja.
  - Simpan memakai `onSaveStaff` yang sudah ada (memperbarui `staff_schedules` di semua cabang keanggotaan) → **langsung dipakai matriks absen, jadwal hari ini, dan evaluasi KPI/disiplin**.
  - Tombol **Detail** membuka modal lama untuk data lengkap (NIK, alamat, PIN, akses cabang, dll).
- Kartu daftar staff lama tetap ada di bawah tabel untuk tampilan/ringkasan dan aksi cepat.
- Perubahan ini tidak menambah endpoint/migrasi — memakai `UPDATE_STAFF` yang sudah ada.

## 3. Sinkronisasi

| Data | Sumber setelah perubahan |
|---|---|
| Jam/hari kerja default | `staff_schedules` (disimpan dari tabel atau modal Detail) |
| Variasi per tanggal / rolling / OFF | `staff_shift_assignments` (Jadwal Shift) — menang atas pengaturan |
| Rencana hari ini di layar absen | assignment hari ini → fallback `staff_schedules` |
| Matriks | gabungan assignment semua cabang + fallback `staff_schedules`; kode cabang dari absensi aktual/assignment/keanggotaan |
| KPI & disiplin | assignment per tanggal menentukan hari kerja vs OFF; fallback `workDays` pengaturan |

## 4. Validasi

| Cek | Hasil |
|---|---|
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| Unit test | **85/85 lulus** |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

Tidak ada migration baru.

## 5. Cara uji

1. **Settings → Karyawan & Shift**: ubah jam shift + hari kerja seorang staf langsung di tabel → **Simpan** → toast sukses; buka matriks absen → baris staf menampilkan jam baru.
2. **HR → Detail Absen**: pastikan judul “Gabungan Semua Cabang”; sel menampilkan kode cabang + jam; coba filter `BGR-01` / `BGR-02`.
3. Jadwalkan staf di cabang berbeda pada dua tanggal (Jadwal Shift) → sel tanggal itu menampilkan kode cabang lain dan jam shift cabang tersebut; clock-in di cabang berbeda → tooltip menunjukkan “Hadir di …”.
4. Karyawan dengan anggota 2 cabang tanpa assignment → sel menampilkan `BGR-01+BGR-02` (atau kode cabang keanggotaan).
