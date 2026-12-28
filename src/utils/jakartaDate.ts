/** Tanggal (YYYY-MM-DD) menurut jam outlet. toISOString() memakai UTC, sehingga sebelum pukul 07.00 WIB hasilnya masih kemarin. */
export const jakartaDateKey = (date: Date | string = new Date()): string =>
  new Date(date).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
