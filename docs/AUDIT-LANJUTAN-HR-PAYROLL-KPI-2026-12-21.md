# Audit Lanjutan HR / Karyawan / Absen / Payroll / KPI — 21 Desember 2026

Sesi lanjutan setelah review pemilik atas hasil pertama. Fokus:
1. Revisi kebijakan **topping POS** → tidak boleh memblokir pembayaran.
2. Audit **alur bayar/simpan POS** (anomali & tabrakan state).
3. Audit **payroll, absensi, manajemen karyawan, KPI/disiplin** setelah migrasi 078.

## 1. Topping POS — kebijakan final

Keputusan pemilik: di POS kasir **tidak wajib ON/OFF dan pembayaran bisa melewatkan topping**.
Aturan wajib hanya untuk Self Order.

| Lapisan | Perubahan |
|---|---|
| `src/server/orderManagement.ts` | Validasi `wajib dipilih` + `minimum pilihan` hanya untuk `source === 'SELF_ORDER'`. POS bebas topping; validasi `max` & opsi tetap. |
| `src/components/POS/CondimentSelectionModal.tsx` | `isGroupRequired(group, false) = false` (POS) → modal boleh dikonfirmasi tanpa pilihan; Self Order tetap wajib KUAH/ISIAN + required/minSelect. |
| `src/components/POS/CashierView.tsx` | Preflight blocking commit `60cb482` dicabut: Bayar/Simpan langsung memproses; saklar Topping hanya mengatur tampilan modal pilihan. |
| `src/utils/condimentUtils.ts` | Helper `getMissingRequiredCondiments` dihapus (tidak relevan lagi); test preflight-nya diganti `tests/condimentPolicy.test.ts`. |

**Alur final:** Topping ON → klik menu → modal pilihan muncul (opsional, boleh kosong) → tambah item → **Bayar** → PaymentModal → sukses. Topping OFF → klik menu → langsung masuk keranjang → Bayar → sukses. Self Order tetap memaksa pilihan wajib seperti sebelumnya.

## 2. Anomali alur POS yang ditemukan & diperbaiki

- **Keranjang hilang saat Simpan gagal.** `CashierView` memanggil `onSaveHoldOrder(draft)` lalu langsung `handleClearCart()`; `App.handleSaveHoldOrder` async dan menelan error (toast) → bila server menolak/offline, input kasir terhapus.
  - Perbaikan: `handleSaveHoldOrder` mengembalikan `Promise<boolean>`; CashierView menunggu hasil dan hanya mengosongkan keranjang bila hasilnya bukan `false`.
- **Pesan 400 topping tidak menyebut menu** → pesan sekarang `{grup} wajib dipilih untuk {nama menu}` (hanya Self Order yang masih bisa memicunya).
- Tidak ada perubahan pada alur bayar lain (PaymentModal, idempotency key, retry) selain hal di atas.

## 3. Payroll — temuan setelah jadwal per tanggal (067) & HR satu pintu (074)

| # | Temuan | Bukti | Perbaikan |
|---|---|---|---|
| 1 | **Telat/lembur dihitung nol** untuk karyawan yang dijadwalkan lewat **Jadwal Shift per tanggal**. `FINALIZE_PAYROLL_PERIOD` hanya membaca `events.schedule_id` → `staff_schedules`; event baru mengisi `assignment_id` (067), `schedule_id` bisa null | `attendanceManagement.ts` menulis `assignment_id`; payroll hanya `schedule_id` | Payroll memuat `staff_shift_assignments` periode & resolve jadwal: **assignment → fallback schedule_id**. Late, grace, spans_midnight, overtime memakai assignment |
| 2 | **Kasbon lintas cabang tidak dipotong.** Finalisasi & tandai dibayar memfilter `staff_advances.branch_id = cabang HR`, padahal kasbon disimpan di cabang asal pengajuan | Query finalize & mark-paid `.eq('branch_id', payload.branchId)` | Kedua query memakai `tenant_id + user_id + deduct_month + status`; potongan & pencocokan kasbon diambil semua cabang |
| 3 | **Sesi ganda sehari saling menimpa** di payroll (`openClockInByStaff` satu event per staff) & **zona waktu memakai zona cabang HR** untuk semua event | Kode lama | Tumpukan CLOCK_IN/OUT (LIFO) per staff; zona waktu per **cabang event** (fallback cabang HR) untuk tanggal/period/telat |
| 4 | Draft slip di UI tidak menampilkan lembur/penalty bertingkat | Catatan draft memang sudah menyatakan finalisasi yang menghitung | Tidak diubah; finalisasi tetap sumber angka final (dokumentasi dipertegas) |

Validasi perhitungan: assignment `starts_at`, `grace_minutes`, `spans_midnight`, `work_date` (067) sudah tersedia; `staff_schedules` lama tetap menjadi fallback. Tidak ada perubahan skema.

## 4. Evaluasi KPI & disiplin — penyempurnaan

| # | Temuan | Perbaikan |
|---|---|---|
| 1 | Evaluasi memakai `attendanceRecords` yang dimuat App (default **30 hari terakhir**, limit 2000) → bulan lama tidak akurat; awal bulan terpotong | `DisciplinePanel` memuat **data absensi lengkap bulan terpilih** via `GET /api/attendance?from&to` (`listCloudAttendance` menerima range). Indikator "Memuat data absensi bulan ini…" & tombol Segarkan |
| 2 | Risiko auto-terbit memakai data bulan lain/stale saat ganti bulan | `loadedMonth` + `loadingMonth` + `monthLoadFailed` + `month === currentMonth` guard: auto-terbit hanya bulan berjalan setelah data lengkap; bulan lama harus manual |
| 3 | `trackingStart` dari data 30 hari → alpha bulan lama terlewat | `trackingStart` dihitung dari gabungan data bulan + data App, fallback `${month}-01` |
| 4 | Simpan aturan sebelum data HR termuat bisa menimpa kebijakan dengan draft default | `saveDisciplineRules` & `saveHrPolicy` menolak bila `data.hrConfig` belum ada (toast jelas) |
| 5 | Karyawan hanya melihat peringatan, belum KPI pribadi | Tab **Disiplin Saya** menampilkan KPI bulan terpilih (skor, telat/alpha/lupa clock-out, rekomendasi SP) dari data bulan penuh |

Status migrasi: **078 sudah diterapkan** ke `ggsupply-supabase-zaht9r-db-1` (21 Des). Screenshot eksekusi ulang pemilik menunjukkan `already exists, skipping` (idempoten) dan verifikasi `tabel = hr_discipline_warnings`, `kolom_aturan = t`. Tidak ada migration baru pada sesi ini.

## 5. Manajemen karyawan, absensi, KPI — hasil audit

| Aspek | Status |
|---|---|
| Manajemen karyawan (staff ↔ branch_members ↔ user_profiles) | Terisolasi tenant/cabang; menonaktifkan staff = `is_active=false`; tindakan disiplin memakai jalur yang sama. Tidak ada perubahan |
| Absensi lintas cabang | Event + assignment + sesi sudah konsisten; evaluasi membaca bulan penuh; `minutesLate` dihitung setelah grace |
| Payroll | 3 bug di atas diperbaiki; angka final tetap dari finalize server; draft hanya estimasi |
| KPI | Skor & level transparan di UI; rumus tertulis di panel; auto-terbit hanya bulan berjalan; riwayat & status peringatan tersimpan |
| Notifikasi & konfirmasi | `DISCIPLINE_WARNING` masuk lonceng HR → tab Disiplin; karyawan konfirmasi; manajemen tindak lanjut dengan konfirmasi |
| Keamanan tindakan | Hanya manajemen; tidak bisa menindak sendiri/manajemen; tenant & periode divalidasi; keputusan tercatat |

## 6. Validasi

| Cek | Hasil |
|---|---|
| `npm.cmd run lint` | lulus |
| Unit test | **83/83 lulus** (termasuk 2 test kebijakan topping) |
| `npm.cmd run build` | sukses |
| `git diff --check` | bersih |

## 7. Catatan & batasan

- Auto-evaluasi berjalan saat tab Disiplin dibuka (bulan berjalan) / tombol Segarkan; belum cron latar belakang.
- Bulan lama: data bulan diambil on-demand; bila gagal dimuat, evaluasi jatuh ke data 30 hari dengan peringatan di UI dan auto-terbit dimatikan.
- Draft slip payroll tetap tidak memuat lembur/penalty bertingkat sampai finalisasi (perilaku lama, ditulis di catatan draft).
- Tindakan cabut akses/putus kerja mengubah keanggotaan & profil; butuh konfirmasi dan tidak bisa di-undo dari layar disiplin.
- Belum ada alur banding/keberatan karyawan formal.
