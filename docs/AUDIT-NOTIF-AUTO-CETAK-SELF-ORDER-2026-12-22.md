# Audit Notifikasi & Auto-Cetak Self-Order — 22 Desember 2026

Laporan: saat kasir POS sedang input order langsung, dan saat melakukan update di tablet POS, notifikasi dari order meja **self-order tidak auto-cetak dan tidak muncul**.

## Temuan audit

| # | Akar masalah | Dampak |
|---|---|---|
| 1 | **`isFirstLoad` menahan notifikasi saat effect realtime di-mount ulang.** Saat kembali ke POS/KDS dari tab lain (Meja, Shift, Inventory, Pengaturan, portal), effect memakai kursor sinkron yang masih ada → menjalankan `syncIncremental()`/`applyOrderUpdates()`, BUKAN `refresh()`. Padahal `isFirstLoad` hanya di-set `false` di `refresh()` → notifikasi & auto-cetak di jalur inkremental/bertarget tertahan terus-menerus. | Order masuk terlihat di daftar (state ter-update) tetapi tanpa suara, tanpa lonceng/flash, tanpa auto-cetak. Juga order yang masuk saat muat awal (`refresh` pertama) dilewati. |
| 2 | **Pemantau tab lain tidak pernah auto-cetak.** Saat `needsLiveOrders` false (kasir di Meja/Shift/Inventory/Pengaturan), `handle()` hanya memanggil `registerIncomingOrders` + `announceCustomerOrder`. Blok `printKitchenTicket` tidak ada di jalur ini. | Saat kasir melakukan update meja/tab lain, self-order berbunyi (kalau audio siap) tetapi tiket dapur tidak pernah tercetak. Saat kembali ke POS, temuan #1 membuat notifikasi berikutnya ikut hilang. |
| 3 | **State deteksi lokal per-effect & tidak monoton.** `knownItemQuantities` diinisialisasi ulang dari `orders` setiap effect mount; respons lama yang tiba terlambat bisa menurunkan nilai known (`known = next`), memicu notifikasi/auto-cetak ganda; `isFirstLoad` juga mematikan deteksi di `applyOrderUpdates`. | Notifikasi bisa hilang setelah pindah tab, atau justru dobel saat respons tumpang-tindih. |
| 4 | **Auto-cetak tidak dibatasi portal.** Tidak ada penjaga agar auto-cetak hanya berjalan di terminal Kasir saat dispatcher dipakai bersama. | Bila pemantau tab lain ditambah auto-cetak tanpa penjaga, tablet portal Owner bisa ikut mencetak tiket dapur. |

## Perbaikan

### 1. Aturan deteksi terpusat — `src/utils/orderIncomingRules.ts`

- `createIncomingOrderTracker(baselineAt)`: `knownQty`, `notifiedQty`, `baselineAt`.
- `observeIncomingOrders(orders, tracker)` → `{ customerOrders, otherNewOrders }`.
  - **Order pelanggan** (`SELF_ORDER`/`MERCHANT_API`, bukan CANCELLED, qty > 0) masuk notifikasi/auto-cetak bila:
    - qty > `notifiedQty` **dan** (dibuat setelah baseline terminal aktif **atau** qty naik dari yang sudah dikenal).
    - Order lama sebelum login / muat ulang tidak memicu alarm saat muat awal.
    - Order baru yang masuk **saat muat awal** tetap terdeteksi.
  - `knownQty` & `notifiedQty` **monoton** → respons lama tidak menurunkan, notifikasi ganda dicegah.
  - Order POS/non-pelanggan tidak pernah masuk `customerOrders`; hanya untuk bunyi order umum (`otherNewOrders`) — tidak auto-cetak.
- Tracker berada di **ref App** → bertahan saat effect POS/KDS di-mount ulang (pindah tab/portal) dan dipakai bersama pemantau tab lain.

### 2. Satu jalur notifikasi bersama — `dispatchCustomerOrderAlertsRef` di `App.tsx`

Dipakai oleh **semua** jalur deteksi: `refresh()` (muat penuh), `syncIncremental()`, `applyOrderUpdates()` (realtime bertarget), dan pemantau tab lain.

Isi jalur:
1. `registerIncomingOrdersRef` → lonceng “Pesanan masuk” + flash popup + alarm native + edge blink.
2. Suara/announce (`soundNotificationsEnabled`, bukan di KDS — KDS punya bunyinya sendiri).
3. Toast “Pesanan Self-order Masuk” / merchant.
4. **Auto-cetak tiket dapur** `printKitchenTicket` untuk pesanan pelanggan, **jika `systemPortal === 'KASIR'` dan `printerConfig.autoPrintKitchenOnNewOrder`** — kini juga berjalan saat kasir di tab Meja/Shift/Inventory/Pengaturan.
   - Order input kasir tetap **tidak** auto-cetak.
   - Portal Owner tidak ikut mencetak tiket dapur.

### 3. Penghapusan penahan `isFirstLoad`

- `isFirstLoad` kini hanya dipakai untuk retry muat awal (jika 3x gagal).
- Deteksi memakai tracker/baseline, sehingga:
  - notifikasi bekerja lagi setelah pindah tab / remount effect;
  - order yang masuk saat initial load terdeteksi;
  - `applyOrderUpdates` tidak lagi buta saat muat awal;
  - notifikasi & auto-cetak tidak dobel (notifiedQty).
- Jalur auto-cetak lama yang terduplikasi di `refresh()`/`syncIncremental()`/`applyOrderUpdates()` dihapus; semua lewat dispatcher.

## Alur yang kini benar

| Skenario | Hasil |
|---|---|
| Kasir di POS, mengetik/menyimpan order langsung; self-order meja masuk | Lonceng + flash + alarm/suara + toast + auto-cetak tiket dapur. Order POS sendiri tidak auto-cetak. |
| Kasir pindah ke Meja/Shift/Inventory untuk update, lalu self-order masuk | Tetap terdeteksi & **auto-cetak** (portal Kasir). |
| Setelah itu kembali ke POS | Tracker bersama tidak reset → order berikutnya tetap berbunyi + tercetak. |
| Muat awal/remount dengan order lama masih aktif | Order lama tidak memicu alarm/print ulang; order baru (setelah terminal aktif) terdeteksi. |
| Dua event/realtime + polling untuk order yang sama | Hanya satu notifikasi & satu tiket dapur (notifiedQty). |
| Respons fetch lama datang setelah data lebih baru | Tidak menurunkan known, tidak memicu notifikasi ganda. |
| KDS aktif | KDS memutar bunyinya sendiri; App tidak menambah announce ganda. Auto-cetak tetap satu kali. |
| Portal Owner | Lonceng/notifikasi tetap berjalan seperti sebelumnya; auto-cetak tiket dapur tidak dijalankan. |

## Validasi

| Cek | Hasil |
|---|---|
| `tests/orderIncomingRules.test.ts` | 10/10 lulus |
| Seluruh unit test | **100/100 lulus** |
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

Tidak ada perubahan skema/migrasi.

## Cara uji di produksi

1. Hard refresh tablet POS (Ctrl+Shift+R) agar memuat build baru.
2. Buka POS, mulai input order langsung (jangan bayar dulu), lalu kirim self-order dari HP meja → pastikan lonceng/flash, suara, toast muncul dan tiket dapur tercetak.
3. Pindah ke Meja/Shift/Inventory (update sesuatu), kirim self-order lagi → harus tetap muncul & tercetak.
4. Kembali ke POS, kirim self-order lagi → harus tetap muncul & tercetak; tidak ada cetakan ganda.
5. Cek saklar auto-cetak di header (ikon printer) dalam keadaan AKTIF.
