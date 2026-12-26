# Stabilisasi Absen & Tambah Pesanan Self-Order — 26 Des 2026

Lanjutan `HANDOVER-CLAUDE-CODE-2026-12-25.md`. Status: **live di produksi 26 Des 2026**
(commit `1bffbfb`, aset `index-6uigKyaH.js`, migrasi 079 dan 080 terpasang).

## Akar masalah absen (bukti query agregat read-only produksi, 26 Des)

Server menganggap sesi "lupa clock-out" tepat setelah **12 jam**, padahal jadwal outlet
12–13 jam (132 dari 138 baris `staff_schedules`).

| Bukti | Angka |
|---|---|
| Clock-out normal sejak 1 Des yang jatuh di jam ke-12 | 17 |
| Event clock-in yang punya dua sesi (AUTO_CLOSED + CLOSED) | 19 |
| Sesi OPEN basi (> 12 jam) saat dicek | 3 dari 5 |
| Clock-out ± 23 jam (ditekan esok harinya) sejak 1 Des | 4 |

Clock-out normal selalu < 13 jam; clock-in hari berikutnya selalu > 20 jam. Batas baru
**18 jam** memisahkan keduanya (`src/server/attendanceSession.ts`).

## Yang berubah

**Absen**
- Sesi basi tidak lagi mengunci tombol di "Clock out"; layar langsung menawarkan clock-in
  dan memberi tahu clock-out kemarin tidak tercatat. Sesi 14–18 jam yang sudah ganti hari
  mendapat pilihan "Mulai shift baru".
- `requestId` dipakai ulang saat mencoba lagi; server mengembalikan absen yang sama.
- Event + sesi: bila sesi gagal ditulis, event dibatalkan (tidak ada "berhasil" palsu).
- Gangguan database/Auth sesaat → 503 "coba lagi", bukan logout atau aturan GPS lama.
- Batas waktu jaringan 20 dtk (upload selfie 60 dtk); selfie terunggah dipakai ulang.
- GPS: sampel kasar pertama tidak langsung memutus "di luar area"; titik yang dikirim
  selalu berasal dari verifikasi terakhir.
- Rumus telat satu (`computeMinutesLate`), termasuk shift lewat tengah malam.
- Riwayat diambil per 1000 baris. `PGRST_DB_MAX_ROWS=1000` di produksi, jadi kenaikan
  batas ke 5000 pada 25 Des **tidak pernah berlaku**.
- **Payroll:** pasangan masuk–pulang > 18 jam tidak lagi dihitung lembur (dulu s.d. 36 jam).

**Self-order**
- T3: tambah pesanan idempoten (`client_request_id`, migrasi 079); order pertama yang
  responsnya hilang juga dikenali dan token meja diterbitkan ulang ke HP yang sama.
- T4: urutan lock append menjadi order → meja, sama dengan pembayaran (migrasi 079).
- T2: umur token maksimal 8 jam sejak order dibuat (migrasi 079).
- T5: **koreksi audit** — trigger produksi sudah menghapus token (migrasi 060).
- T6: panggilan `DONE` > 30 hari dihapus saat kasir menandai selesai.

## Hasil rilis 26 Des 2026

- Backup: `/root/pos-pro-backup-pre079-20261226.dump` di VPS (terbaca `pg_restore`).
- Migrasi 080: 19 sesi kembar diarsipkan dan digabung; `attendance_events` tetap 803 baris;
  tidak ada sesi kembar atau event yatim tersisa.
- `/api/health` = `ready`. Uji dengan login dan perangkat asli belum dilakukan.

## Urutan rilis (sudah dijalankan)

1. Backup database.
2. Jalankan `202612260079_self_order_append_idempotency.sql` (aman sebelum deploy).
3. Deploy aplikasi, tunggu container baru live.
4. Baru jalankan `202612260080_attendance_session_integrity.sql`: merapikan 19 sesi kembar
   (disalin dulu ke `attendance_sessions_dedupe_archive`) + index unik. **Jangan sebelum
   deploy**: server lama masih membuat sesi kembar.

## Belum dikerjakan

- T1 (order pertama palsu dari jauh): butuh keputusan pemilik, karena `AGENTS.md`
  menetapkan QR permanen tanpa token.
- Overload lama `append_self_order_items(uuid,uuid,jsonb,bigint)` masih ada di produksi,
  tidak dipakai kode, hanya bisa dipanggil `service_role`.
- Peringatan "total berubah" di PaymentModal saat tamu menambah pesanan.
- E2E di perangkat fisik (kamera, GPS, tablet, printer) dan dengan login produksi.

## Verifikasi

110 unit test, typecheck, build, `git diff --check` lulus. Migrasi 079/080 diuji di PGlite
dengan skema minimal (bukan salinan produksi). Layar absen diuji di browser dengan server
tiruan: sesi basi, lewat hari, sinyal putus, bentrok perangkat, server mati.
