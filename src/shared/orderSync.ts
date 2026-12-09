/**
 * Batas jumlah baris untuk sinkron order INKREMENTAL.
 *
 * Dipakai bersama oleh server (sebagai .limit() kueri) dan klien (untuk
 * mendeteksi hasil yang terpotong). Keduanya WAJIB memakai nilai yang sama:
 * bila klien mengira batasnya lebih besar daripada yang dipakai server, ia
 * tidak akan pernah menyadari hasilnya terpotong, dan kursornya akan
 * melompati order yang tidak terkirim — tepat bug yang konstanta ini cegah.
 */
export const INCREMENTAL_ORDER_SYNC_LIMIT = 200;
