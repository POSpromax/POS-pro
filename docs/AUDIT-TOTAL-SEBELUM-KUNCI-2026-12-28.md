# Audit total sebelum dikunci - 28 Desember 2026

Status: **live 28 Desember 2026 pukul 20.39 WIB** (commit `b3175ec`, migrasi 083 terpasang). Backup sebelum rilis: `/root/pos-pro-backup-pre083-20261228.dump`.

## Urutan rilis
1. Backup database produksi.
2. Jalankan `202612280083_audit_integrity.sql` **sebelum** deploy. Server lama tetap jalan dengan migrasi ini; server baru membutuhkannya.
3. Push ke `main`, tunggu live, lalu muat ulang semua tablet kasir dan dapur.
4. Rilis saat sepi: HP tamu yang masih membuka halaman lama perlu memuat ulang sebelum menambah pesanan.

## Yang diperbaiki
- **Riwayat kasir:** self-order yang lunas hilang karena tidak punya shift pembuat. Sekarang memakai shift bayar (`shiftOfRecord`).
- **Tidak saling menimpa:** kasir mengirim `expectedItemIds`; server menolak (409) bila isi bill sudah berubah. Aturan gabung/muat ulang ada di `src/utils/orderSync.ts`.
- **Pembayaran:** `expectedTotal` dicocokkan di `finalize_order_payment`. Shift yang sudah ditutup ditolak.
- **Dapur per stasiun:** RPC `set_kitchen_progress` menerima item yang terlihat; pesanan selesai setelah semua stasiun selesai.
- **Arsip shift:** omzet dibaca berhalaman; sebelumnya terpotong batas 1.000 baris.
- **Privasi:** halaman publik tidak lagi mengirim ID pesanan aktif, titik GPS absen, dan jadwal. Staf tidak bisa menulis order/pembayaran langsung ke database atau membaca data pribadi rekan.
- **Layar kasir:** antrean di tablet/HP, keranjang tetap ada saat pindah tab, peringatan sebelum dibuang, peringatan nomor meja.
- **Tanggal:** jurnal, kasbon, dan jatah makan staf memakai WIB.

## Menunggu keputusan pemilik
- Tombol bayar Transfer belum ada; yang tersedia Tunai, QRIS, Debit, dan merchant.
- Laporan memakai tanggal pesanan dibuat, sedangkan shift memakai waktu bayar.
- Matriks Hak Akses hanya menyembunyikan menu; server memeriksa peran, bukan matriks itu.

## Batas yang diketahui
- Auto-cetak bisa terlewat bila printer mati; pesanan tetap tampil di popup dan layar dapur.
- Selfie absen tidak diverifikasi wajahnya, dan PIN kembar belum ditolak.
- Tiga saklar merchant (auto-accept, sync stok, KDS ke driver) belum berfungsi dan sudah diberi keterangan.
