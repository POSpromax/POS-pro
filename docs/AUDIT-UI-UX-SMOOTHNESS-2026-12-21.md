# Audit UI/UX & Optimasi Smoothness — 21 Desember 2026

Pemicu: screenshot Dashboard Owner (1920×1080, lebar efektif ±1280px) menunjukkan beberapa elemen terasa kasar:
toggle **Gabungan / Per Outlet** tertutup tombol quick-access, kartu KPI tidak sejajar, dan beberapa elemen mengganggu. Audit diperluas ke tampilan yang baru diubah (matriks absen, tabel pengaturan karyawan, transisi modul, login).

## Temuan & perbaikan

| # | Temuan | Perbaikan |
|---|---|---|
| 1 | **Launcher quick-access fixed (54px) menutupi konten kiri bawah** — di screenshot menutupi tab “Gabungan” sampai terpotong | Di desktop (`md+`) launcher disembunyikan; menu quick-access dibuka dari tombol hamburger HeaderBar dan muncul di kiri-atas (di bawah header). Di mobile launcher tetap ada, halaman dashboard diberi `pb-28` agar konten terakhir tidak tertutup. |
| 2 | **Grid KPI pecah 3+1** pada lebar ±1024–1279px: hero `sm:col-span-2` + 3 kartu → satu kartu `Stok Kritis` orphan di baris sendiri | Breakpoint `lg:grid-cols-4` (bukan `xl`), hero tidak lagi span 2 → 4 kartu sejajar; ukuran angka Omset responsif `clamp(22px, 2.1vw, 30px)` + `break-words`; tinggi/padding seragam. |
| 3 | **Toggle Gabungan/Per Outlet di bawah fold** — harus scroll untuk mengganti cakupan | Toggle + chip outlet dipindah ke atas kartu KPI, langsung di bawah header; `aria-pressed` ditambah. |
| 4 | **Pill “Ketuk untuk mengaktifkan suara notifikasi” berkedip (`animate-pulse`, ring amber) dan muncul di dashboard/konfigurasi Owner** — menutupi konten, terasa kasar | Hanya dirender di portal Kasir (`systemPortal === 'KASIR'`), gaya diubah menjadi banner lembut non-kedip (border amber, latar putih, `animate-fadeIn`). |
| 5 | **Transisi tab lazy-load hanya spinner + teks “Memuat modul…”** (layar kosong sesaat) | `RouteFallback` diganti skeleton layout (header, 4 kartu KPI, 2 panel) + `aria-busy`/`sr-only`; tetap ringan, `prefers-reduced-motion` sudah dihormati CSS global. |
| 6 | **Sel matriks absen terlalu ramai** — jam `08:00–16:00` terpotong 2 baris; baris tinggi; kode cabang 7px sulit dibaca; kode lama `000000` muncul | Kode cabang jadi pill lembut `BGR-01`; jam ringkas satu baris `08–16` (jam desimal tetap `08:30`), tooltip tetap `08:00–16:00`; hari ini ditandai bulat hijau; kolom hari diperlebar; id cabang lama/tidak dikenal diabaikan; multi-lokasi jadi `BGR-01+1` + detail di tooltip. |
| 7 | **Tabel Pengaturan Karyawan** — belum ada pencarian; ikon search menimpa placeholder (`.ui-input` padding menang); outlet tak dikenal tampil `000000` | Tambah kolom cari (nama/role/outlet); perbaiki padding ikon (`!pl-8`); hanya tampilkan kode cabang yang dikenal (fallback cabang aktif); empty state pencarian; ringkasan perubahan & tombol Simpan semua tetap. |
| 8 | **Hover dashboard memakai inline `onMouseEnter/onMouseLeave`** (menulis style langsung, rawan jank) & baris perbandingan tanpa cursor pointer | Diganti transisi CSS (`hover:border`, `hover:bg`, `transition-colors`), ditambah `focus-visible` ring; cursor pointer pada baris. |
| 9 | **Layout utama Owner** (`xl:grid-cols-[1fr_1.3fr]`) menumpuk di lebar ±1280 | Turun ke `lg:` agar menu navigasi & status outlet berdampingan; kartu outlet tetap responsif. |

## Bukti verifikasi (browser)

- **Produksi** (`https://pos.ggsupply.id`): halaman login termuat, judul “Bakso Ujo POS”, outlet & Cloud Auth tampil; `/api/health` 200 ready; bundle live memuat fitur-fitur terbaru.
- **Visual setelah perbaikan** diverifikasi memakai **Chrome headless (CDP) pada build demo lokal** (`vite` dev dengan Vite env dikosongkan → Offline Mode; data demo) di:
  - **1280×720**: 4 kartu KPI satu baris (x=20/333/646/959, y=222), toggle di y≈169–201, FAB `display:none`, menu cepat di (16,88) 236×624; dashboard, Per Outlet, tabel karyawan, matriks absen & KPI terlihat rapi.
  - **390×844**: kartu stack 358px, tanpa overflow horizontal, FAB tetap tersedia, padding bawah dashboard 112px.
- Screenshot: `.dsh-tmp/ui-audit-demo/` (`f01-dashboard-final`, `f02-settings-table-final`, `f03-attendance-matrix-final`, `m01-dashboard-mobile`, `m02-dashboard-mobile-menu`).
- **Catatan**: akses computer-use ke jendela Chrome yang sedang login tidak diberikan (prompt izin timeout), jadi tampilan setelah login di produksi tidak bisa diambil langsung; verifikasi visual memakai data demo dengan kode yang sama + screenshot produksi dari pemilik sebagai baseline. Login page produksi & bundle produksi diverifikasi langsung.

## Validasi

| Cek | Hasil |
|---|---|
| `npm.cmd run lint` (`tsc --noEmit`) | lulus |
| Unit test | **85/85 lulus** |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

## Batasan

- Verifikasi visual memakai data demo (angka 0, 5 staff contoh) — angka produksi bisa berbeda; layout/responsive tidak bergantung data.
- Perubahan murni UI/UX; tidak ada perubahan skema, query, atau aturan bisnis. Tidak ada migrasi baru.
- Screenshot mobile memakai emulasi 390×844; belum diuji pada perangkat fisik.
