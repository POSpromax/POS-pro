-- Kas diharapkan boleh negatif: pengeluaran shift bisa melebihi modal + penjualan
-- tunai (mis. belanja bahan dari laci). Batasan >= 0 membuat penutupan shift
-- gagal dan shift menggantung; sekarang angkanya tersimpan apa adanya dan
-- muncul sebagai selisih +/- di Z-Report serta notice halaman shift.
alter table public.cashier_shifts drop constraint if exists cashier_shifts_expected_cash_check;
