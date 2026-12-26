# Handover untuk Claude Code — POS-Pro (25 Desember 2026)

> **Lanjutan 26 Des 2026:** [STABILISASI-ABSEN-DAN-APPEND-2026-12-26.md](STABILISASI-ABSEN-DAN-APPEND-2026-12-26.md) — akar masalah absen, T2–T6, urutan rilis migrasi 079/080.

Dokumen ini merangkum **apa yang sudah dikerjakan**, **temuan audit terbaru**, dan **apa yang harus dilanjutkan** di Claude Code. Baca bersama:
- [AUDIT-MEJA-SELFORDER-TOKEN-2026-12-25.md](AUDIT-MEJA-SELFORDER-TOKEN-2026-12-25.md) — audit meja aktif, token perangkat, fitur panggil, absensi, menu.
- [AUDIT-NOTIF-AUTO-CETAK-SELF-ORDER-2026-12-22.md](AUDIT-NOTIF-AUTO-CETAK-SELF-ORDER-2026-12-22.md) — perbaikan notifikasi/auto-cetak.
- [JADWAL-SHIFT-AUTO-SINKRON-2026-12-21.md](JADWAL-SHIFT-AUTO-SINKRON-2026-12-21.md), [MATRIKS-GABUNGAN-TABEL-KARYAWAN-2026-12-21.md](MATRIKS-GABUNGAN-TABEL-KARYAWAN-2026-12-21.md), [AUDIT-UI-UX-SMOOTHNESS-2026-12-21.md](AUDIT-UI-UX-SMOOTHNESS-2026-12-21.md), [AUDIT-LANJUTAN-HR-PAYROLL-KPI-2026-12-21.md](AUDIT-LANJUTAN-HR-PAYROLL-KPI-2026-12-21.md).
- `AGENTS.md` (kontrak engineering), `docs/NEXT_OPTIMIZATION_HANDOFF.md` (riwayat panjang; sebagian sudah historis).

## 1. Snapshot & status

| Item | Nilai |
|---|---|
| Workspace | `D:\Project\VPS-MIGRASI\apps\pos-pro` |
| Branch aktif | `feat/pos-pro-realtime-open-platform` (sinkron dengan `origin`; `main` juga di-fast-forward) |
| Commit terbaru sesi ini | **`06a2749`** — `feat(meja): panggil pelayan dari HP + lonceng kasir; audit token/meja & optimasi absensi` (dokumen handover ini di `982c297`) |
| Commit sebelumnya | `7b4f38e` (notif/auto-cetak self-order), `0c6b7da` (auto-fill jadwal), `5ace6c3` (UI/UX), `ec53572` (matriks gabungan + tabel karyawan), `980c6b1` (jadwal absen otomatis) |
| Produksi | `https://pos.ggsupply.id` (Dokploy auto-deploy dari `main`, container `ggsupply-pospro-ajf6ic`) |
| DB produksi | container `ggsupply-supabase-zaht9r-db-1` di VPS `31.97.221.55` (jangan tertukar dengan stack `ktmkll`) |
| Test suite | **100/100 lulus**; `npm.cmd run lint` (`tsc --noEmit`) lulus; `npm.cmd run build` sukses; `git diff --check` bersih |
| Migrasi terakhir diterapkan | **078** (`hr_discipline_warnings`/`discipline_rules`). **066** (`table_service_requests`) terverifikasi ada di DB. Tidak ada migrasi baru di sesi 25 Des. |

> Deploy Dokploy memakan ±8–12 menit (build Nixpacks). Setelah push `06a2749`, verifikasi `Last-Modified` + aset `index-*.js` baru + `GET /api/health` → `status: ready`. Aset sebelum sesi ini: `index-CaFDaLcA.js` (commit `7b4f38e`); setelah deploy cari hash baru di HTML.

### Status deploy sesi 25 Des
- Commit `06a2749` sudah di-push ke `main` & branch fitur.
- **Terverifikasi live 25 Des 2026 11:48 WIB** (container `ggsupply-pospro-ajf6ic` baru, `Up`, `GET /api/health` → `status: ready`):
  - `Last-Modified`: Fri, 25 Dec 2026 04:48:00 GMT;
  - aset utama berubah → **`index-mJy7re5o.js`** (sebelumnya `index-CaFDaLcA.js`);
  - marker bundle baru ADA: `Panggil Kasir`, `Minta Bill`, `Bantuan Lain`, `Panggilan meja`, `Hanya HP pemesan awal`.
- Untuk rilis berikutnya: push ke `main` → tunggu build Dokploy ±8–12 menit → cek `Last-Modified` + hash aset + marker di `check-prod-final.mjs` (perbarui daftar marker sesuai perubahan). Jika build gagal, lihat log `/etc/dokploy/logs/ggsupply-pospro-ajf6ic/`.

## 2. Aturan kerja wajib (ringkas dari `AGENTS.md`)

1. Supabase = satu-satunya sumber data operasional. `localStorage`/`sessionStorage` hanya untuk preferensi terminal/sesi perangkat yang memang didesain (mis. device session self-order, printer config, terminal unlock).
2. Jangan fallback ke localStorage saat cloud aktif.
3. Semua query/mutasi membawa konteks tenant + cabang; API sensitif wajib validasi sesi, membership, role.
4. **Schema change = migration baru (079+)**, jangan edit migration yang sudah diterapkan. Backup DB sebelum migrasi.
5. Jangan menjalankan seed/import/cleanup/order uji di production tanpa target tenant/cabang yang disetujui pemilik.
6. Self-order dikecualikan dari redesign UI besar tanpa fase khusus.
7. Validasi wajib sebelum push: `npm.cmd run lint`, `npm.cmd run build`, `git diff --check`, test suite (`node --import tsx --test tests/*.test.ts`).
8. Jangan mencetak token/kunci/password ke chat atau file. Dokumen ini sengaja tanpa kredensial.

## 3. Akses & operasi

- **Git push**: commit di repo app → `git checkout main && git merge --ff-only feat/... && git checkout feat/...` → jalankan script push tersimpan `.dsh-tmp/push-stored-cred.ps1` (mengambil kredensial Windows Credential Manager; jangan salin isinya). Push trigger auto-deploy Dokploy.
- **SSH**: `ssh root@31.97.221.55`. Pola aman: susun script/SQL lokal → base64 → `ssh root@... "echo <b64> | base64 -d | bash -s"`.
- **DB**: `docker exec -i ggsupply-supabase-zaht9r-db-1 sh -lc 'psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' < query.sql`. Jangan pakai `$$`/kutip SQL rumit di dalam `sh -lc '...'`; gunakan heredoc/stdin seperti di atas.
- **Deploy logs**: `/etc/dokploy/logs/ggsupply-pospro-ajf6ic/...` (file terbaru sesuai timestamp). `docker ps --filter name=ggsupply-pospro`.
- **Kontainer DB juga berisi stack lain** (`ggsupply-supabase-ktmkll-*`) — abaikan. POS-Pro memakai `ggsupply-supabase-zaht9r-*`.
- **Cek cepat produksi**: `Invoke-WebRequest https://pos.ggsupply.id` → header `Last-Modified`; `node .dsh-tmp/check-prod-final.mjs` (marker bundle); `/api/health` → `ready`. Marker baru sesi 25 Des: `Panggilan meja`, `Panggil Kasir`, `Minta Bill`, `Bantuan Lain`, `TableServiceBell` text; aset hash berubah.
- **Browser/computer-use**: jangan andalkan CUA untuk Chrome yang sudah login — prompt izin berulang kali timeout. Login butuh PIN petugas (jangan tanya/tebak di chat; minta pemilik yang memasukkan atau uji manual). Halaman publik (`/order/...`) & login page bisa dibuka headless/HTTP.
- **Mode demo lokal** (untuk uji UI tanpa cloud): jalankan Vite dev dengan env Vite dikosongkan (di PowerShell, Windows menghapus env kosong → pakai spasi `' '`), `PORT=5199`, `DISABLE_HMR=true`; login demo PIN tidak dipakai untuk produksi. Mode demo tidak bisa menguji endpoint cloud/realtime; gunakan hanya untuk visual.

## 4. Yang sudah dikerjakan (20–25 Des 2026)

| Commit | Inti |
|---|---|
| `60cb482` | Disiplin & peringatan otomatis (migrasi 078, panel Disiplin, RPC/UI); POS topping required (kemudian direvisi) |
| `a3cb2df` | Topping **POS opsional** (Self-Order tetap wajib) + perbaikan payroll (assignment 067 → telat/lembur; kasbon lintas cabang; sesi ganda; timezone) + evaluasi KPI bulan penuh + simpan POS tidak mengosongkan keranjang saat gagal |
| `980c6b1` | Jadwal absen otomatis baca Pengaturan Karyawan (`staff_schedules`) saat tidak ada assignment; tampil di matriks (`08–16`) + evaluasi disiplin memakai assignment 067 |
| `ec53572` | Matriks gabungan semua cabang + filter cabang + kode cabang/lokasi + jam ringkas; tabel Pengaturan Karyawan inline (jam/hari kerja/status, Simpan semua, pencarian) |
| `5ace6c3` | Polish UI/UX: hilangkan FAB desktop yang menutupi toggle, grid KPI 4 kolom, pindah toggle ke atas, audio pill hanya kasir & tidak berkedip, skeleton `RouteFallback`, sel matriks lebih rapi, search ikon tabel, dll. |
| `0c6b7da` | Auto-fill Jadwal Shift dari Pengaturan Karyawan (workDays + jam, LIBUR, garis putus-putus = auto; manual menang), header hari+tanggal sticky, refresh/fokus sync |
| `7b4f38e` | Notifikasi + auto-cetak self-order diperbaiki: tracker bersama `orderIncomingRules` (baseline, known/notified monoton), satu dispatcher untuk semua jalur, auto-cetak juga saat kasir di tab lain (portal Kasir), `isFirstLoad` tidak lagi menahan notifikasi, dedupe ganda |
| **`06a2749`** | **Fitur panggil**: UI tombol Panggil Kasir/Minta Bill/Bantuan Lain di layar sukses self-order + `TableServiceBell` di header portal Kasir (polling 12 dtk, suara+toast, daftar, selesaikan); dedupe per meja+jenis; copy meja merah & token; batas data absensi bulanan 2000→5000; dokumen audit 25 Des |

File-file kunci yang diubah sesi ini: `src/App.tsx`, `src/components/SelfOrder/SelfOrderLandingPage.tsx`, `src/components/Tables/TableServiceBell.tsx` (baru), `src/components/Tables/QuickTableModal.tsx`, `src/server/serviceRequests.ts`, `src/server/attendanceManagement.ts`, `docs/AUDIT-MEJA-SELFORDER-TOKEN-2026-12-25.md`.

## 5. Temuan audit & backlog untuk Claude Code

Rincian + bukti ada di `AUDIT-MEJA-SELFORDER-TOKEN-2026-12-25.md`. Urutan prioritas yang disarankan:

### P0 — verifikasi & keamanan meja/self-order
1. **E2E fitur panggil + notifikasi + auto-cetak + jadwal shift** di tablet produksi (setelah hard refresh):
   - Self-order dari HP → layar sukses → tekan **Panggil Kasir / Minta Bill / Bantuan Lain** → lonceng “Panggilan” di header kasir berbunyi & muncul toast; tekan **Tandai selesai** → hilang.
   - Ulangi saat kasir sedang input order POS langsung & saat kasir di tab Meja/Shift → notifikasi + tiket dapur tetap tercetak; tidak ganda.
   - Jadwal Shift auto-fill dari Pengaturan Karyawan terlihat; ubah jam/hari di tabel karyawan → muat ulang Jadwal Shift → ikut berubah.
   - Catat hasil di dokumen handover/tests; perbaiki bila ada bug UI nyata.
2. **Amankan order pertama tanpa token meja** (T1 di audit): siapa pun yang tahu URL cabang + nomor meja `READY` bisa order. Usulan: token QR meja bertanda tangan atau PIN meja acak; rate limit per IP/perangkat; pertimbangkan approval kasir. Butuh keputusan pemilik + migrasi.
3. **Idempotensi append** (T3): tambahkan `client_request_id` unik untuk item tambahan (RPC `append_self_order_items` + tabel/kolom idempotensi); retry jaringan harus mengembalikan order sama, bukan menambah item dobel. Tambah test.
4. **Race append vs pembayaran** (T4): `append_self_order_items` lock tabel→order; `finalize_order_payment` lock order lalu trigger deferred update tabel → potensi deadlock. Samakan urutan lock / advisory lock per meja; retry singkat; jika total berubah saat kasir buka PaymentModal, tampilkan peringatan/muat ulang total.
5. **Siklus token** (T2, T5): batasi umur absolut (bukan sliding 4 jam tanpa batas), rotasi token per append, dan tambah migration 079 agar trigger pelepasan meja membersihkan `self_order_session_token_hash` + `self_order_session_expires_at`; `syncTableForOrder` backup sudah membersihkan, trigger normal belum.
6. **Retensi `table_service_requests`** (T6): purge berkala DONE > 30 hari / batasi catatan sensitif.

### P1 — stabilitas absensi, menu, panggilan
7. **Absensi**: paginasi/agregasi KPI untuk >5000 event/bulan (batas kini 5000 untuk `from+to`); verifikasi `effective_date` legacy di `staff_schedules`; uji beban matriks/Disiplin bulanan; audit ulang `listCloudAttendance` default 30 hari.
8. **Fitur panggil**: bila polling 12 dtk dianggap kurang/terlalu boros, pertimbangkan realtime broadcast (butuh migration/policy) atau interval adaptif; putuskan apakah tombol panggil juga muncul di landing saat sesi aktif; dukung catatan bebas per panggilan; uji mobile.
9. **Menu**: invalidasi/penyesuaian cache katalog publik (60 dtk) saat menu diubah; tampilkan pemberitahuan harga berubah saat checkout; uji E2E edit harga/toggle/stok habis/topping; audit konsistensi `effectiveMenuItems` vs `publicCatalog`.
10. **Kepatuhan/keselayakan**: belum ada teks privasi/consent di self-order (nama pelanggan & catatan), belum ada kebijakan retensi data panggilan; tinjau QR permanen + nomor meja; pastikan PIN/role & RLS; jangan menaruh kredensial di repo/dokumen.

### P2 — UI/UX & dokumentasi
11. Verifikasi visual setelah login: dashboard, Jadwal Shift sticky, matriks, tabel karyawan, self-order call card, lonceng baru pada header mobile/desktop (ada kemungkinan crowding; saat ini label bell disembunyikan <sm, badge angka tetap).
12. Perbarui `README.md`/`NEXT_OPTIMIZATION_HANDOFF.md` bila fitur/backlog berubah; pastikan semua dokumen tautan tidak mati.
13. Pertimbangkan auto-reload/PWA prompt yang lebih jelas setelah deploy agar tablet tidak memakai bundle lama (saat ini perlu hard refresh).

## 6. Peta kode penting

| Area | File |
|---|---|
| Realtime order, notifikasi & auto-cetak, panggilan bell | `src/App.tsx` (tracker `incomingTrackerRef`, `dispatchCustomerOrderAlertsRef`, `TableServiceBell`), `src/utils/orderIncomingRules.ts`, `src/components/Tables/TableServiceBell.tsx`, `src/components/Navigation/IncomingOrderBell.tsx`, `src/services/orderService.ts` |
| Meja & self-order | `src/server/orderManagement.ts` (checkout/append/pay), `src/server/tableSession.ts`, `src/server/selfOrderSessionToken.ts`, `src/server/publicCatalog.ts`, `src/server/serviceRequests.ts`, `src/components/SelfOrder/SelfOrderLandingPage.tsx`, `src/components/Tables/QuickTableModal.tsx` |
| Migrasi kunci | `202612090060_stock_reservation_and_table_addon_token.sql` (checkout_self_order, append_self_order_items), `202612100066_table_service_requests.sql`, `202612080059_release_table_on_paid.sql`, `202608170029_repair_payment_shift_attribution.sql` (finalize_order_payment), `202612210078_hr_discipline_warnings.sql` |
| Absensi/HR | `src/components/Attendance/AttendanceHrPanel.tsx`, `DisciplinePanel.tsx`, `ShiftSchedulePanel.tsx`, `src/server/attendanceManagement.ts`, `scheduleManagement.ts`, `hrManagement.ts`, `src/utils/autoShiftPlan.ts`, `hrDiscipline.ts` |
| Payroll/KPI | `src/server/hrManagement.ts` (FINALIZE_PAYROLL_PERIOD, kasbon lintas cabang, assignment), `hrHome.ts`, `tests/hrDiscipline.test.ts`, `hrHome.test.ts` |
| Menu/katalog | `src/server/publicCatalog.ts`, `orderManagement.ts` (validasi harga/stok), `src/services/catalogService.ts`, `src/components/Settings/*`, `src/utils/condimentUtils.ts` |
| UI global | `src/components/Navigation/Sidebar.tsx`, `HeaderBar.tsx`, `SuperOwnerDashboardView.tsx`, `src/components/Settings/SettingsView.tsx`, `src/App.tsx` (RouteFallback) |

## 7. Perintah verifikasi

```powershell
cd D:\Project\VPS-MIGRASI\apps\pos-pro
npm.cmd run lint
node --import tsx --test tests/*.test.ts
npm.cmd run build
git diff --check
```

Cek produksi:
```powershell
$r = Invoke-WebRequest https://pos.ggsupply.id -UseBasicParsing
$r.Headers['Last-Modified']
$r.Content | Select-String -Pattern 'assets/index-[^"]+\.js' -AllMatches
Invoke-WebRequest https://pos.ggsupply.id/api/health -UseBasicParsing
```

DB read-only (contoh):
```
docker exec -i ggsupply-supabase-zaht9r-db-1 sh -lc 'psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' < query.sql
```
Bukti audit 25 Des (saat itu): 30 meja (16 READY & self-order aktif, 0 OCCUPIED, 0 self-order UNPAID), `table_service_requests` total 2 (0 OPEN), RLS aktif 1 policy, token columns ada; endpoint `/api/public-service-request` & `/api/service-requests` merespons 400 untuk payload kosong (aktif).

## 8. Batasan & yang belum diverifikasi

- **Belum ada uji E2E dengan login produksi** pada sesi 21–25 Des: akses CUA ke Chrome yang login timeout; tidak ada order uji dibuat di produksi (sesuai aturan). Semua verifikasi = unit test, typecheck, build, probe endpoint/DB read-only, bundle marker. **Wajib** uji manual/Claude Code dengan akun berwenang sebelum menyatakan fitur baru stabil.
- Fitur panggil (tombol di HP + lonceng kasir) & perubahan cepat UI belum diuji visual; hanya lolos build/lint.
- Perangkat fisik (tablet Android/APK, printer Bluetooth, kamera/GPS absensi) tidak diuji di sesi ini.
- Mode demo hanya untuk visual; jangan menyimpulkan perilaku cloud/realtime dari demo.
- State database bisa berubah setelah 25 Des (order baru, meja terisi); angka bukti di atas adalah snapshot saat audit.
- Analisis lanjutan (Claude Code) disarankan mulai dari: baca 2 dokumen audit terbaru, cek status deploy, lalu jalankan E2E terarah & prioritaskan P0 keamanan meja/append.
