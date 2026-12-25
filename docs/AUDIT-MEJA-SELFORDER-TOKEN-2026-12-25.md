# Audit Meja Aktif, Order Tambahan, Token Perangkat & Fitur Panggil — 25 Des 2026

Audit read-only pada kode + migrasi + database produksi (query `SELECT`), tanpa membuat
order/transaksi uji di produksi. Fokus pertanyaan pemilik:

1. Meja aktif **merah** (`OCCUPIED`) masih bisa menerima **order tambahan** — apakah benar, aman, dan selayaknya?
2. Token perangkat yang sudah pernah order — sejauh mana bisa disalahgunakan (“iseng”)?
3. Apakah perlu **fitur panggil** (panggil kasir/pelayan)?
4. Cek ulang **stabilitas absensi, fitur menu, UI/UX & sinkronisasi**.

## 1. Ringkasan jawaban

| Pertanyaan | Jawaban audit |
|---|---|
| Meja merah masih bisa tambah pesanan? | **Ya, by design — tetapi hanya dari HP pemesan awal** yang memegang token sesi meja, dan hanya selama tagihan **UNPAID**, meja `OCCUPIED`, `self_order_enabled=true`, `active_order_id` cocok, token valid & belum kedaluwarsa. Perangkat lain yang scan QR ditolak. Setelah **PAID / CANCELLED / reset / dinonaktifkan**, tambahan ditolak. |
| Apakah fitur panggil perlu? | **Ya — dan sebenarnya backend-nya sudah ada** (migrasi 066: tabel `table_service_requests`, endpoint `/api/public-service-request` + `/api/service-requests`, service klien `serviceRequestService.ts`). Yang belum ada hanya **UI**-nya. Pada sesi ini UI diwire: tombol panggil di layar sukses self-order + lonceng “Panggilan” di header kasir. |
| Apakah token bisa dipakai iseng? | Ada **risiko residual** yang perlu ditangani di iterasi berikutnya: token bearer disimpan di `localStorage` HP (TTL 4 jam, diperpanjang 4 jam setiap append), tidak terikat perangkat; siapa pun yang memegang HP/browser tersebut bisa menambah item. Selain itu **order pertama** bisa dibuat siapa saja yang tahu URL publik cabang + nomor meja yang sedang `READY` (tanpa token QR meja). Detail & rekomendasi di §3. |
| Stabilitas absensi | Tidak ada regresi dari perubahan 21–22 Des; test lulus. Ditemukan 1 risiko skala: batas 2000 baris data absensi per permintaan dapat memotong bulan penuh untuk tim besar → dinaikkan ke 5000 untuk rentang eksplisit; paginasi penuh tetap backlog. |
| Fitur menu | Tidak ditemukan bug kritis baru pada alur harga/stok/ketersediaan. Catatan: cache katalog publik 60 detik (`stale-while-revalidate` 300) → perubahan menu bisa terlambat tampil di HP pelanggan; harga & stok tetap divalidasi server saat order. |
| UI/UX & sinkronisasi | Perbaikan 21–22 Des sudah live; sesi ini menambah legenda meja merah + tombol panggil + lonceng; butuh verifikasi visual setelah login (lihat batasan). |

## 2. Meja aktif & order tambahan — alur aktual

Bukti kode:
- `src/server/orderManagement.ts` (`POST /api/orders`, source `SELF_ORDER`) memeriksa sebelum append:
  - tabel `restaurant_tables`: `self_order_enabled === true`, `status === 'OCCUPIED'`, `active_order_id === appendToOrderId`;
  - `verifySelfOrderSessionToken(rawToken, hash, expires_at)` — SHA-256 constant-time, TTL 4 jam;
  - order target: `payment_status === 'UNPAID'`, bukan `CANCELLED`;
  - shift kasir aktif + rate limit 5 order/menit per meja (semua self-order).
- RPC `append_self_order_items` (`202612090060_stock_reservation_and_table_addon_token.sql`) mengulang pemeriksaan yang sama dengan `FOR UPDATE` (tabel lalu order), menambah `order_items` baru (`kitchen_status=PENDING`), mengembalikan order ke `NEW` agar KDS/bunyi memproses item baru, dan memperpanjang `self_order_session_expires_at = now() + 4 hours`.
- Penguncian meja: `checkout_self_order` hanya untuk meja `READY`; setelah order pertama, meja `OCCUPIED`, `active_order_id` terisi, token hash tersimpan.
- Pelepasan meja: trigger `orders_finalize_paid_table_state` (migrasi 059) melepas meja saat `payment_status=PAID` atau `status=CANCELLED` → `READY` (jika self-order aktif) + `active_order_id=null`.
- Klien: `SelfOrderLandingPage.tsx` menyimpan sesi perangkat (`omnipos_so_device_session_v1:<branchId>` di `localStorage`, `savedAt` + token, TTL 4 jam); menghapusnya otomatis saat meja tidak lagi dimiliki bill / order lunas / dibatalkan. Tombol **“Tambah Pesanan ke Meja”** hanya muncul bila `deviceSession` ada.
- DB saat audit (read-only): 30 meja; 16 `READY` + self-order aktif; 0 `OCCUPIED`; 0 order self-order UNPAID; tidak ada hash token tertinggal pada meja non-`OCCUPIED`.

**Kesimpulan:** meja merah bisa menerima tambahan **hanya** dari HP pemesan awal; ini fitur yang diinginkan (tamu bisa pesan minuman/ tambahan tanpa panggil kasir). Yang perlu diperjelas adalah komunikasi & pengamanan (lihat §4).

## 3. Risiko token perangkat & penyalahgunaan (“iseng”)

| # | Risiko | Bukti | Dampak | Rekomendasi |
|---|---|---|---|---|
| T1 | **Order pertama dapat dipalsukan dari jarak jauh** — QR publik memakai URL permanen cabang + nomor meja; tidak ada token/tanda tangan meja. Siapa pun yang tahu URL & nomor meja `READY` (mis. dari foto QR) dapat membuat order baru selama shift buka. | `SelfOrderLandingPage` hanya input nomor meja; server `checkout_self_order` cuma cek `status=READY`, `self_order_enabled`, shift aktif, stok. Rate limit hanya 5/menit **per meja**. | Order palsu / spam dapur, biaya bahan (reservasi stok) & waktu kasir; bisa lintas meja. | Pertimbangkan **table token bertanda tangan di QR** (atau PIN meja 4 digit acak) untuk order pertama; alternatif batas per-IP/perangkat + approval kasir; minimal monitoring. Butuh keputusan produk + migrasi. |
| T2 | **Token sesi bearer di localStorage, 4 jam sliding** | `selfOrderSessionToken.ts` TTL 4 jam; `append_self_order_items` memperpanjang `expires_at` +4 jam tiap append; tidak terikat device fingerprint; tersimpan localStorage. | Siapa pun yang memakai HP/browser yang sama (atau menyalin token via XSS) bisa menambah item ke bill aktif selama UNPAID; sesi bisa diperpanjang tanpa batas absolut. | Batasi umur absolut (mis. dari `created_at` + 4 jam, bukan sliding), rotasi token tiap append, ikat perangkat (device id + rotasi), dan bersihkan hash saat meja dilepas. |
| T3 | **Tidak ada idempotensi untuk append** — hanya order pertama yang memakai `client_request_id`. | `append_self_order_items` tidak menerima/menyimpan request id; `order_items` bisa dobel bila retry jaringan setelah commit pertama tetapi respons hilang. | Item tambahan ganda; tagihan & cetakan ganda. | Tambah `client_request_id` unik pada append (tabel request/add-on atau kolom idempotensi) dan kembalikan order yang sama untuk retry; tambah test. |
| T4 | **Race append vs pembayaran** — `append_self_order_items` lock **tabel → order**; `finalize_order_payment` lock **order** lalu trigger deferred meng-update tabel saat commit. | RPC & trigger di atas; urutan lock berlawanan. | Potensi deadlock Postgres (salah satu request gagal/500) bila tamu append tepat saat kasir bayar; juga bila append menang sebelum finalize, total berubah → validasi cash “Jumlah uang kurang” (aman secara uang, tetapi error di kasir). | Samakan urutan lock / pakai advisory lock per meja; retry singkat untuk deadlock; tampilkan pesan “tagihan berubah, muat ulang total” di kasir. |
| T5 | **Trigger pelepasan meja tidak menghapus token hash/expires_at** | `finalize_paid_order_table_state` hanya set status, `active_order_id`, `updated_at`; `syncTableForOrder` (fallback) memang menghapus hash, tetapi tidak dipanggil pada jalur PAY normal. | Token lama tetap tersimpan di DB setelah meja READY (tidak bisa dipakai karena `active_order_id` null & RPC cek), tetapi merupakan sisa kredensial; jika ada bug/regresi cek aktif bisa berisiko. | Migrasi 079: set `self_order_session_token_hash=null, self_order_session_expires_at=null` saat meja dilepas; atau trigger clear. |
| T6 | **`table_service_requests` tumbuh tanpa retensi** | tabel ada (2 baris DONE saat audit); tidak ada purge. | Data lama menumpuk, privasi kecil (nama? tidak, hanya nomor meja + catatan). | Tambah pembersihan berkala (mis. DONE > 30 hari) di RPC/CRON; jangan izinkan catatan sensitif. |

Catatan positif:
- Harga, menu, condiment, stok dan shift selalu divalidasi ulang di server/RPC (harga tidak dari browser).
- `self_order_session_token_hash` disimpan sebagai SHA-256, bukan plaintext; token tidak pernah ditaruh di URL/log.
- KDS/POS memakai realtime + polling cadangan; token tidak dipakai untuk endpoint staf.

## 4. Fitur “Panggil” — status & yang dikerjakan

**Sudah ada sebelumnya (live):**
- Migrasi `202612100066_table_service_requests.sql`: tabel `table_service_requests` (tipe `CALL_WAITER|ADD_ORDER|BILL|OTHER`, status `OPEN|DONE`, RLS SELECT untuk anggota cabang; write hanya service_role). **Terverifikasi ada di DB produksi**: RLS aktif, 1 policy, 2 baris (semua DONE), 0 open.
- `src/server/serviceRequests.ts` + endpoint di `server.ts`:
  - `POST /api/public-service-request` (publik, rate limit 6/menit per IP, dedupe 45 detik per meja);
  - `GET/POST /api/service-requests` (staf, `resolveBranchActor`; GET daftar open 6 jam, POST `RESOLVE`).
  - Kedua endpoint hidup di produksi (uji body kosong → HTTP 400, tanpa efek samping).
- `src/services/serviceRequestService.ts` sudah lengkap (belum pernah dipakai UI).

**Belum ada:** tombol bagi pelanggan & lonceng bagi kasir → fitur tidak berfungsi walau backend siap.

**Dikerjakan sesi ini:**
- Tombol di layar **Pesanan berhasil** self-order: **Panggil Kasir** (`CALL_WAITER`), **Minta Bill** (`BILL`), **Bantuan Lain** (`OTHER`); cooldown klien 45 detik + pesan; memakai nomor meja sesi.
- **`TableServiceBell`** di header (portal Kasir): polling 12 detik (`visibilityState` visible + fokus), lonceng jumlah panggilan, bunyi + toast untuk panggilan baru, daftar panggilan, tombol **Tandai selesai**; hanya tampil sebagai bukan attendance terminal.
- Perbaikan dedupe server: sebelumnya dedupe 45 detik per meja mengabaikan **jenis** panggilan → panggilan “Minta Bill” tepat setelah “Panggil Kasir” dianggap duplikat. Sekarang dedupe per `(meja, jenis)`.
- Copy di meja & self-order diperjelas: meja merah = bill aktif; tambahan hanya dari HP pemesan awal; perangkat lain ditolak.

**Sisa pekerjaan fitur panggil:** verifikasi E2E setelah login (POS + HP), pertimbangkan realtime (broadcast) menggantikan polling bila trafik tinggi, retensi data DONE, dan apakah tombol panggil juga perlu muncul di landing saat sesi aktif (sekarang ada di layar status pesanan).

## 5. Stabilitas absensi — hasil cek ulang

- Seluruh test (100) lulus; `tsc` & build lulus.
- Perbaikan 21–22 Des (jadwal otomatis dari Pengaturan Karyawan, jadwal per tanggal di matriks/disiplin, matriks gabungan + kode cabang, sticky header) tidak mengubah perhitungan inti; test `autoShiftPlan`, `hrDiscipline`, `attendancePoints`, `hrHome`, `orderIncomingRules` lulus.
- **Temuan yang diperbaiki sesi ini:** `GET /api/attendance` membatasi `unified ? 2000 : 500` baris. Untuk satu bulan penuh (Disiplin/Matriks lewat `from`+`to`) tim ≥ ±40 staf dapat melewati 2000 event; karena query diurutkan terbaru dulu, baris **terlama** hilang → alpha awal bulan & KPI salah. Kini rentang eksplisit memakai batas **5000** baris; default 30 hari tetap 2000.
- **Sisa risiko/backlog:**
  - Belum ada paginasi if `>5000` event/bulan — jangka panjang pindahkan agregasi KPI/alpha ke SQL (RPC) atau paginasi.
  - Tampilan Jadwal Shift auto-fill + sticky header belum diuji visual setelah login (butuh akun/PIN); logic unit-tested.
  - `staff_schedules` legacy dibaca dengan `effective_date is null`; jadwal lama yang punya `effective_date` tidak ikut fallback rencana hari ini (server context) — perlu dicek data historis.
  - Draft slip payroll belum memasukkan lembur/penalty bertingkat sampai finalisasi (by design, sudah tertulis di UI).
  - Batas jam telat memakai `Math.max(tenantPolicyGrace, schedule.grace_minutes)` — pastikan kebijakan satu pintu sudah sesuai keinginan pemilik.

## 6. Fitur menu — hasil cek ulang

- Harga menu/condiment selalu diambil dari DB saat order (`orderManagement.ts`), bukan dari browser; menu publik memfilter `is_available=true` + stok/reservasi (`publicCatalog.ts`).
- Topping POS opsional & Self-Order wajib (KUAH/ISIAN + required) konsisten di modal & server; test `condimentPolicy` lulus.
- Tidak ditemukan bug kritis baru pada menu. Catatan:
  - Cache `/api/public-catalog`: `s-maxage=60, stale-while-revalidate=300` → menu baru/nonaktif bisa telat tampil di HP pelanggan sampai ~1–5 menit; harga/stok tetap dicek saat checkout.
  - Harga berubah saat pelanggan sudah di keranjang: total final dari server bisa berbeda dari tampilan; pertimbangkan pesan “harga diperbarui” di layar sukses.
  - Katalog publik tidak menampilkan menu nonaktif; pastikan operator menunggu cache saat mengaktifkan promo mendadak.
- Uji E2E menu (edit harga, toggle tersedia, stok habis, topping) belum dilakukan di sesi ini.

## 7. UI/UX & sinkronisasi — status

- Perbaikan 21–22 Des sudah live (dashboard, quick-access, matriks, tabel karyawan, auto-fill jadwal, notifikasi/auto-cetak self-order).
- Tambahan sesi ini: legenda meja merah, tombol panggil pelanggan, lonceng panggilan di header (desktop: teks “Panggilan”; mobile: ikon + badge).
- **Sinkronisasi:** `TableServiceBell` memakai polling 12 detik (hemat; belum realtime). Panggilan muncul paling lambat ~12 detik setelah dikirim (biasanya < 12 dtk).
- **Catatan PWA/tab lama:** tab yang sudah terbuka tidak otomatis memuat bundle baru setelah deploy → **wajib hard refresh** (Ctrl+Shift+R) di tablet kasir; ini juga penyebab tombol quick-access lama masih terlihat pada screenshot pemilik sebelum refresh.
- **Batasan verifikasi:** akses computer-use ke Chrome yang login waktu ini tidak diberikan (prompt izin timeout); verifikasi visual produksi setelah login belum dapat dilakukan. Uji E2E wajib dilakukan manual atau di Claude Code dengan akses browser.

## 8. Bukti & verifikasi sesi ini

| Cek | Hasil |
|---|---|
| Unit test (`tests/*.test.ts`) | **100/100 lulus** |
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |
| DB produksi | `table_service_requests` ada, RLS aktif, 0 open; 30 meja (16 READY), 0 occupied, 0 self-order UNPAID |
| Endpoint publik | `POST /api/public-service-request` → 400 (aktif); `GET /api/service-requests` → 400 (aktif) |
| `table_service_requests` migration 066 | sudah diterapkan di produksi |

Tidak ada migrasi baru yang dijalankan pada sesi ini. Rekomendasi migrasi 079+ ada di handover.
