# Aturan meja dengan QR permanen (26 Des 2026)

Status: migrasi 081 terpasang di produksi 26 Desember 2026; aplikasi dirilis lewat push ke `main` pada hari yang sama.

QR yang tertempel di meja sudah dicetak permanen: alamatnya tidak berubah dan tidak ada
nomor atau token tambahan.

| Warna | Status | Arti | Ketuk nomor |
|---|---|---|---|
| Abu | DISABLED | Mati, order dari HP ditolak | Aktifkan |
| Hijau | READY | Diaktifkan kasir, menunggu order | Matikan |
| Merah | OCCUPIED | Ada bill belum lunas | Lihat bill |

- Pembayaran terkonfirmasi, order batal, atau pindah meja: meja lama menjadi abu.
- Makanan selesai tetapi belum dibayar: tetap merah.
- Pembaruan dapur pada order yang sudah lunas tidak mematikan meja yang sudah diaktifkan
  untuk tamu berikutnya.
- Layar meja (ikon di header dan menu Meja) memakai kisi yang sama, `TableToggleGrid`.
- Tamu yang scan sebelum meja aktif cukup menekan "Mulai pilih menu" lagi.

## Batas yang disadari
Selama meja hijau, siapa pun yang tahu link cabang dan nomor meja bisa mengirim order
pertama. Aktifkan meja hanya saat ada tamu. Nomor sekali pakai tidak dipakai atas
keputusan pemilik karena QR sudah dicetak.

## Rilis
1. Backup, lalu migrasi `202612260081_disable_table_on_settled.sql`. Status meja saat ini
   tidak disentuh dan aplikasi versi lama tetap berjalan.
2. Deploy, muat ulang tablet kasir.
3. Tekan "Matikan semua meja kosong" sekali di tiap cabang yang mejanya masih selalu aktif.
