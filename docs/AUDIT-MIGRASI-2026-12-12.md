# Audit Migrasi & Deploy POS-Pro — 12 Desember 2026

Dokumen ini menjawab satu pertanyaan: **adakah migrasi database yang belum
dijalankan?** Jawabannya berbeda antara database produksi dan database yang
tercatat di `.env` repositori.

## Ringkasan

| Lingkungan | Status migrasi | Bukti |
|---|---|---|
| **Produksi** `https://db-pos.ggsupply.id` | **Lengkap sampai `202612100066`** | tabel & kolom yang diperiksa ada semua |
| **`.env` repo** `ddowusdxpbqoqrjfhmcl.supabase.co` (lama) | **Tertinggal 4 migrasi**: `060` (kolom), `061`, `065`, `066` | objek tidak ditemukan |

Kesimpulan operasional:

1. **Produksi tidak perlu migrasi baru.** Men-deploy aplikasi versi terbaru aman
   dari sisi skema.
2. **`.env` repositori menunjuk database lama.** Pengembangan/uji lokal yang
   memakai berkas itu akan gagal pada fitur self-order "Tambah Pesanan" (kolom
   token sesi meja) dan panel Open Platform (tabel merchant belum ada). Ini
   database lama, bukan produksi — jangan dipakai lagi.
3. **Tidak ada perubahan skema pada pekerjaan 12 Desember** (perbaikan suara,
   volume, dan kustomisasi landing). Semuanya disimpan di
   `branch_operational_config.profile_overrides` (JSON) yang sudah ada, jadi
   tidak perlu migration `067`.

## Bukti probe database produksi

Diambil read-only lewat REST PostgREST dengan kunci publik yang tertanam di
bundle produksi (`https://pos.ggsupply.id`).

| Migrasi | Objek | Hasil |
|---|---|---|
| `060` | `restaurant_tables.self_order_session_token_hash` | ADA |
| `060` | `restaurant_tables.self_order_session_expires_at` | ADA |
| `061` | `merchant_integrations`, `merchant_menu_mappings`, `merchant_webhook_events` | ADA |
| `065` | `merchant_integration_secrets` | ADA (401 untuk anon — memang sengaja dikunci, lihat migrasi 065) |
| `066` | `table_service_requests`, kolom `request_type` | ADA |
| `062` | `payments.shift_id` | ADA |
| `063` | `cashier_shifts.expected_cash` | ADA (401 untuk anon; tabelnya ada) |

Seluruh **35 tabel** yang dipakai kode di `src/` juga ditemukan di produksi.
Lima di antaranya menolak anon (401) karena RLS/grant: `attendance_events`,
`cashier_shifts`, `journal_recommendation_dismissals`,
`merchant_integration_secrets`, `staff_schedules` — 401 tetap berarti objeknya
ada.

RPC tidak dapat dipastikan lewat kunci anon (semua `POST /rpc/<nama>` dengan
body kosong menjawab `PGRST202` karena signature tidak cocok dan/atau izin
eksekusi dicabut). Karena tabel dan kolom dari file migrasi yang sama sudah ada,
urutan migrasi di produksi dianggap lengkap sampai `066`.

## Bukti probe database `.env` (lama)

| Migrasi | Objek | Hasil |
|---|---|---|
| `060` | `restaurant_tables.self_order_session_token_hash` / `_expires_at` | TIDAK ADA |
| `061` | `merchant_integrations`, `merchant_menu_mappings`, `merchant_webhook_events` | TIDAK ADA |
| `065` | `merchant_integration_secrets` | TIDAK ADA |
| `066` | `table_service_requests` | TIDAK ADA |

Catatan: RPC `checkout_self_order` dan `append_self_order_items` dari migrasi
`060` **ada** di database lama, tetapi kolom token sesi meja tidak. Artinya file
`060` pernah dijalankan pada revisi lama, lalu isinya bertambah tanpa dijalankan
ulang. Jangan mengandalkan database ini untuk menguji alur self-order.

## Versi yang berjalan di produksi

`main` sudah di-push sampai `925fdb0`, tetapi bundle `pos.ggsupply.id` masih
memuat teks lama (`Mulai Pesan`, `Beri ulasan di Google` hardcoded) dan belum
memuat penanda baru (`KENYARINGAN NOTIFIKASI`, `Pratinjau halaman`,
`landingFeaturedMenuIds`). **Deploy Dokploy belum berjalan** — sesuai catatan
deploy, `autoDeploy` tidak terpicu karena kolom branch kosong. Klik **Deploy**
manual di Dokploy → Projects → GGSUPPLY → pos-pro.

## Cara memeriksa ulang

```powershell
# 1. Skema produksi: ganti <ANON_KEY> dengan kunci publik dari bundle pos.ggsupply.id
$h = @{ apikey = '<ANON_KEY>' }
Invoke-RestMethod -Headers $h 'https://db-pos.ggsupply.id/rest/v1/restaurant_tables?select=self_order_session_token_hash&limit=1'
Invoke-RestMethod -Headers $h 'https://db-pos.ggsupply.id/rest/v1/table_service_requests?select=request_type&limit=1'

# 2. Versi bundle produksi
(Invoke-WebRequest 'https://pos.ggsupply.id' -UseBasicParsing).Content
```

## Tindakan yang disarankan

1. **Perbarui `apps/pos-pro/.env`** agar menunjuk database yang benar (produksi
   atau staging yang sudah dimigrasi `060`–`066`). Isi hanya URL + kunci
   *publishable* pada variabel `VITE_*`; `SUPABASE_SECRET_KEY` jangan pernah
   ada di berkas yang ikut build klien.
2. **Rotasi kredensial lama** (masih tertunda dari catatan deploy 9 Desember):
   kunci proyek lama pernah terlihat tanpa masker.
3. **Deploy manual** setelah push `main`; verifikasi dengan memeriksa bundle.
4. Bila ingin menghidupkan lagi database lama: jalankan `060` (hanya blok
   `alter table`-nya), lalu `061`, `065`, `066` berurutan. Tidak disarankan —
   lebih baik pensiunkan.
