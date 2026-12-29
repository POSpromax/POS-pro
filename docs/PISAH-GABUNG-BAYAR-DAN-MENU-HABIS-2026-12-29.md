# Pisah tagihan, bagi metode, gabung bayar, dan menu habis (29 Des 2026)

## Kasus Es Teler Original

Master menunya tersimpan "tidak tersedia" di Pasirmulya, padahal bahannya tercatat ada:

1. Satu-satunya jalur yang bisa menulis status itu adalah menyimpan menu di Inventori saat bahannya sedang 0. Statusnya ikut tersimpan dan tidak ada tombol untuk mengembalikannya. Riwayat perubahan tidak tersimpan, jadi ini kesimpulan dari kode dan data, bukan dari log. `keepMenuMasterStock` mencegahnya terulang.
2. Kartu di kasir tetap bisa ditekan, lalu server menolak saat disimpan ("Order Gagal Disimpan").
3. Katalog HP tamu membuang menu itu, sehingga terlihat hilang, bukan habis.
4. Tidak ada cara cepat di kasir untuk menandai habis atau tersedia.

Setelah rilis: ikon meja, tab Menu, ketuk Es Teler Original supaya tersedia lagi. Cireng Keju juga bertanda sama, dan stok bahannya memang 0.

## Aturan sekarang

- **Menu habis** (`menu_items.is_available`): ikon meja, tab Menu, ketuk. Tidak mengubah stok. Di kasir dan HP tamu tampil "Habis".
- Bill lama yang sudah memuat menu habis tetap bisa disimpan dan dibayar; hanya porsi tambahan yang ditolak.
- Menu yang dihentikan permanen sebaiknya dihapus, karena menu nonaktif tampil sebagai "Habis".
- **Bagi pembayaran / gabung tagihan**: `settle_orders`. Semua tagihan lunas bersama atau tidak satu pun; kunci `requestId` mencegah tagihan ganda.
- `payments` boleh berisi beberapa baris per order. `orders.payment_method` memuat bagian terbesar; rincian ada di `payments` dan `orders.notes.payments`. Pembaca metode wajib memakai `paidByMethod`, `paidNonCash`, `formatOrderPayment`, atau `parsePaymentPortions`.
- **Pisah tagihan**: `split_order`. Status dapur ikut pindah, diskon dan pajak dibagi sebanding, sisa pembulatan di bill asal.
- Bill pisahan menunggu lewat `orders.split_table_id`. Meja tetap merah sampai semua bill di meja itu lunas.
- Pesanan online merchant tidak bisa dibagi, digabung, atau dipisah.
