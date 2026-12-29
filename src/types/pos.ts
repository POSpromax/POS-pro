import type { PaymentPortion } from '../shared/paymentPortions';

/**
 * Nusantara POS & Resto Types
 */

export type UserRole = 'SUPER_OWNER' | 'OWNER' | 'MANAGER' | 'KASIR' | 'ADMIN' | 'KITCHEN';

export interface UserAccount {
  id: string;
  name: string;
  pin: string;
  role: UserRole;
  avatar?: string;
  branchIds?: string[];
  isActive?: boolean;
  shiftStart?: string;
  shiftEnd?: string;
  workDays?: number[];
  permissions?: Partial<AccessControlRule>;
  // ── Data Karyawan Lengkap ────────────────────────────────
  phone?: string;           // No. HP/WhatsApp (format Indonesia, misal: 08123456789)
  fullNameKtp?: string;     // Nama lengkap sesuai KTP
  nik?: string;             // NIK 16 digit
  birthPlace?: string;      // Tempat lahir
  birthDate?: string;       // Tanggal lahir (ISO date: YYYY-MM-DD)
  address?: string;         // Alamat sesuai KTP
  joinDate?: string;        // Tanggal mulai bekerja (ISO date: YYYY-MM-DD)
}

export interface PinVerificationResult {
  success: boolean;
  user?: UserAccount;
  message: string;
  remainingAttempts?: number;
  lockedUntil?: string;
}

export type CategoryType = 'ALL' | 'BAKSO' | 'MIE AYAM' | 'MAKANAN' | 'TAMBAHAN' | 'KRIUK' | 'MINUMAN' | 'BUNDLING';

export interface RecipeIngredient {
  rawMaterialId: string;
  rawMaterialName: string;
  amountNeeded: number; // e.g. 150 (grams) or 1 (pcs)
  unit: string;
  // Bahan CUSTOM: tidak terikat master bahan/stok (mis. garam 3 gram).
  isCustom?: boolean;
  customCost?: number; // biaya per SATUAN bahan custom
}

export interface MenuItem {
  id: string;
  name: string;
  category: CategoryType;
  price: number;
  image: string;
  description?: string;
  hppCost: number; // Cost of goods sold calculated from recipe
  ingredients: RecipeIngredient[];
  isAvailable: boolean;
  stockCount?: number; // Calculated or manual
  isAutoStock?: boolean; // Gunakan Resep (Auto-Stock)
  trackStock?: boolean; // false untuk item jasa/manual yang tidak memotong stok
  isManualPrice?: boolean; // POS meminta nama, harga, dan keterangan saat item dipilih
  isSticky?: boolean; // Item permanen/sistem yang tidak bisa dihapus dari inventori
}

export type MaterialGroup = 'MENU' | 'DAPUR' | 'KEMASAN';

export interface RawMaterial {
  id: string;
  name: string;
  unit: 'kg' | 'gram' | 'pcs' | 'liter' | 'pack' | 'porsi' | 'pouch' | 'bungkus' | 'box';
  stockQuantity: number;
  minStockThreshold: number;
  costPerUnit: number; // In IDR
  branchId: string;
  branchName: string;
  group?: MaterialGroup;
  // KEMASAN only: dipotong otomatis sejumlah ini per item pesanan take-away.
  takeAwayUsagePerItem?: number;
}

export interface Branch {
  id: string;
  name: string;
  address: string;
  phone: string;
  isMainBranch?: boolean;
  code?: string;
  isHeadquarters?: boolean;
  managerName?: string;
  gpsLatitude?: number;
  gpsLongitude?: number;
  gpsRadiusMeters?: number;
}

export interface BranchOperationalConfig {
  branchId: string;
  tenantId?: string;
  selfOrderEnabled: boolean;
  selfOrderBaseUrl: string;
  publicOrderSlug?: string;
  profileOverrides?: Partial<RestaurantProfile>;
}

// FREE dipertahankan untuk membaca cache/data lama. Alur baru memakai
// DISABLED -> READY -> OCCUPIED -> DISABLED.
export type TableStatus = 'FREE' | 'DISABLED' | 'READY' | 'OCCUPIED' | 'RESERVED';

export interface RestaurantTable {
  id: string;
  number: string; // e.g. "1", "2", "VIP-1"
  capacity: number;
  status: TableStatus;
  isSelfOrderEnabled: boolean; // Turn on/off customer QR order per table
  activeOrderId?: string;
  branchId?: string;
}

export interface CondimentOption {
  id: string;
  name: string;
  price: number;
  isAvailable: boolean; // Toggle Aktif / Non-Aktif
}

export interface CondimentQuickPreset {
  id: string;
  name: string;
  options: string[];
  kitchenLabel?: string;
}

export type CondimentLegacyQuickPreset = 'BAKSO_ONLY' | 'CAMPUR';

export interface CondimentGroup {
  id: string;
  name: string; // e.g., "Kuah", "ISIAN", "TEH MANIS", "AIR MINERAL", "Tambahan"
  // PAKET = SINGLE (maksimal satu opsi), ADD_ON = MULTIPLE.
  // Mode tidak menentukan wajib/opsional; itu diatur oleh required/minSelect.
  mode: 'ADD_ON' | 'PAKET';
  required?: boolean; // true = wajib memilih minimal satu opsi
  isRequired?: boolean;
  minSelect?: number;
  maxSelect?: number;
  targetCategory?: CategoryType;
  targetCategories?: CategoryType[];
  targetProductIds?: string[];
  targetProductNames?: string[];
  options: CondimentOption[];
  isActive: boolean; // Toggle Aktif / Non-Aktif
  // Label ringkas di KDS saat preset/seluruh opsi tertentu dipilih, mis. "CAMPUR".
  allSelectedLabel?: string;

  // Konfigurasi khusus customer self-order. Disimpan di branch_operational_config.condiment_scopes
  // agar tidak membutuhkan perubahan schema tabel condiment_groups.
  selfOrderRole?: 'NONE' | 'BROTH' | 'FILLING';
  selfOrderDefaultOptions?: string[];
  selfOrderBaksoOnlyOptions?: string[];
  selfOrderCampurOptions?: string[];
  // Racikan cepat tambahan per cabang, mis. MIE SAYUR atau BIHUN SAYUR.
  // Disimpan sebagai metadata konfigurasi agar dua preset legacy tetap stabil.
  quickPresets?: CondimentQuickPreset[];
  // Hanya diisi bila owner sengaja menonaktifkan preset legacy. Jika field
  // belum ada, fallback Bakso Saja/Campur lama tetap dipertahankan.
  disabledQuickPresets?: CondimentLegacyQuickPreset[];
}

export interface SelectedCondimentGroup {
  groupName: string;
  options: string[];
}

export interface OrderItem {
  id: string;
  menuId: string;
  menuName: string;
  price: number;
  quantity: number;
  category: CategoryType;
  notes?: string;
  status?: 'PENDING' | 'PREPARING' | 'DONE';
  selectedCondiments?: SelectedCondimentGroup[];
}

export type OrderType = 'DINE_IN' | 'TAKE_AWAY';
export type OnlineMerchantChannel = 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD';
export type PaymentMethod = 'CASH' | 'QRIS' | 'DEBIT' | 'TRANSFER' | OnlineMerchantChannel;
export type OrderStatus = 'NEW' | 'COOKING' | 'READY' | 'COMPLETED' | 'CANCELLED';
export type DiscountType = 'NONE' | 'STAFF_EATING' | 'PROMO' | 'VOUCHER' | 'SERVICE_RECOVERY' | 'OWNER_COMPLIMENTARY' | 'OTHER';

export interface Order {
  id: string;
  orderNumber: string; // Identitas unik penuh, mis. "POS-MSNWCM6VFDL"
  // Kunci idempotensi yang STABIL untuk satu bill baru, dipakai server agar
  // percobaan ulang tidak membuat order kedua. Kosong untuk order tersimpan.
  clientRequestId?: string;
  /** Id item yang dilihat kasir saat bill dibuka; server menolak menimpa isi yang lebih baru. */
  expectedItemIds?: string[];
  dailyNumber?: number; // Nomor antrean harian per cabang, untuk ditampilkan
  customerName: string;
  notes?: string;
  tableNumber: string;
  type: OrderType;
  merchantChannel?: OnlineMerchantChannel;
  merchantOrderCode?: string;
  // Penghasilan kotor sementara sesuai aplikasi merchant (bila berbeda dari harga POS normal).
  merchantGrossTotal?: number;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  discount: number;
  discountType?: DiscountType;
  total: number;
  paymentMethod?: PaymentMethod;
  /** Terisi hanya bila dibayar dengan lebih dari satu metode; jumlahnya = total. */
  payments?: PaymentPortion[];
  /** Tagihan pisahan yang menunggu di meja milik tagihan asalnya. */
  isSplitBill?: boolean;
  paymentStatus: 'UNPAID' | 'PAID';
  cashPaid?: number;
  change?: number;
  status: OrderStatus;
  /** Petugas sudah menekan "Terima" (status ACCEPTED di database). Dapur tetap melihatnya sebagai NEW. */
  isAccepted?: boolean;
  createdAt: string; // ISO String
  updatedAt?: string; // ISO, jam SERVER (kursor sinkron inkremental)
  shiftId: string;
  createdShiftId?: string;
  paidShiftId?: string;
  completedShiftId?: string;
  branchId: string;
  cashierName: string;
  isOfflineCreated?: boolean;
  syncStatus?: 'SYNCED' | 'PENDING';
  source?: 'POS' | 'SELF_ORDER' | 'MERCHANT_API';
  condimentsEnabled?: boolean;
  parentOrderId?: string;
  // Token sesi perangkat pemesan pertama (dikembalikan sekali saat pembuatan order QR,
  // dihanguskan otomatis di server & perangkat begitu tagihan PAID / CANCELLED / meja direset).
  selfOrderSessionToken?: string;
  appendToOrderId?: string;
  tableSessionToken?: string;
  // Metadata Open Platform Merchant API (GrabFood / ShopeeFood / GoFood)
  externalOrderId?: string;
  merchantPinCode?: string;
  driverName?: string;
  driverPlate?: string;
  platformGrossAmount?: number;
  platformCommissionAmount?: number;
  platformNetPayout?: number;
}

export interface Shift {
  id: string;
  staffId: string;
  staffName: string;
  staffRole: UserRole;
  // Penutup shift bisa berbeda orang/peran dari pembukanya: satu laci kas dipakai
  // bergantian antar-peran. Kosong selama shift masih OPEN.
  closedById?: string;
  closedByName?: string;
  closedByRole?: UserRole;
  startTime: string;
  endTime?: string;
  initialCash: number;
  grossOmset: number;
  posOmset?: number;
  cashSales: number;
  nonCashSales: number;
  merchantOmset?: number;
  merchantBreakdown?: Record<OnlineMerchantChannel, number>;
  totalExpense: number;
  totalIncome: number;
  status: 'OPEN' | 'CLOSED';
  notes?: string;
  actualCash?: number;
  expectedCash?: number;
  varianceAmount?: number;
  branchId?: string;
  branchName?: string;
  scheduledStart?: string;
  scheduledEnd?: string;
}

export interface ExpenseIncomeRecord {
  id: string;
  shiftId: string;
  type: 'EXPENSE' | 'INCOME';
  amount: number;
  description: string;
  timestamp: string;
  recordedBy: string;
}

export interface AttendanceRecord {
  id: string;
  staffId: string;
  staffName: string;
  role: UserRole;
  type: 'CLOCK_IN' | 'CLOCK_OUT';
  timestamp: string;
  /** Zona waktu cabang asal event; dipakai untuk matriks tanggal lintas cabang. */
  timeZone?: string;
  photoUrl?: string;
  photoPublicId?: string;
  requestId?: string;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number;
  distanceMeters?: number;
  location: string;
  status: 'ON_TIME' | 'LATE';
  branchId?: string;
  branchName?: string;
  scheduledStart?: string;
  minutesLate?: number;
  verificationMethod?: 'PIN' | 'PIN_GPS' | 'PIN_GPS_SELFIE';
  gpsValidated?: boolean;
  selfieValidated?: boolean;
  /** Titik absen yang dipilih/dipakai (migrasi 068). */
  locationId?: string;
  locationName?: string;
}

export interface PrinterConfig {
  deviceName: string;
  paperSize: '58mm' | '80mm';
  autoPrintOnPayment: boolean;
  isConnected: boolean;
  bluetoothAddress?: string;
  /** AUTO memilih native Android lebih dahulu, lalu Web Bluetooth BLE. */
  transport?: 'AUTO' | 'WEB_BLE' | 'ANDROID_NATIVE';
  /** ID izin Web Bluetooth; dipakai untuk reconnect tanpa membuka chooser lagi. */
  deviceId?: string;
  serviceUuid?: string;
  characteristicUuid?: string;
  /** Ukuran paket BLE. Nilai kecil lebih kompatibel dengan printer thermal murah. */
  chunkSize?: 20 | 64 | 128 | 256;
  lastConnectedAt?: string;
  /**
   * Auto-cetak tiket dapur (tanpa harga) begitu order baru/tambahan item
   * masuk ke cabang ini. Berlaku per-terminal/device, bisa dinyalakan dari
   * panel Kasir maupun Kitchen (KDS) — keduanya membaca & menulis flag yang
   * sama karena printer terpasang pada device yang sama.
   */
  autoPrintKitchenOnNewOrder?: boolean;
}

export type MerchantChannel = 'GOFOOD' | 'GRABFOOD' | 'SHOPEEFOOD' | 'TIKTOK' | 'LAINNYA';

export interface MerchantFeeConfig {
  platformFeePercent: number;
  promotionPercent: number;
  additionalPercent: number;
  rounding: 100 | 500 | 1000;
}

export interface RestaurantProfile {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  instagram: string;
  tiktok: string;
  logoUrl: string;
  merchantFees?: Partial<Record<MerchantChannel, MerchantFeeConfig>>;
  receiptHeader?: string;
  receiptFooter?: string;
  taxPercentage?: number;
  serviceChargePercentage?: number;
  
  // Landing Page Config
  promoBannerTitle?: string;
  promoBannerDescription?: string;
  wallpaperBackgroundUrl?: string;
  googleReviewUrl?: string;
  // ---- Kustomisasi landing self-order (disimpan per cabang di profile_overrides) ----
  /** Mode tampilan halaman pelanggan. AUTO mengikuti pengaturan gelap/terang HP. */
  landingTheme?: 'LIGHT' | 'DARK' | 'AUTO';
  /** Warna aksen brand (hex), mis. #ff5c1a. */
  landingAccentColor?: string;
  landingHeadline?: string;
  landingSubheadline?: string;
  /** Sapaan kecil di atas judul hero. Kosong = otomatis (pagi/siang/sore/malam). */
  landingGreeting?: string;
  /** Label tombol utama di landing. Bawaan "Mulai Pesan". */
  landingCtaLabel?: string;
  /** Judul seksi promo. Bawaan "Promo & info". */
  landingPromoTitle?: string;
  /** Judul seksi menu andalan. Bawaan "Menu andalan". */
  landingFeaturedTitle?: string;
  /** Tampilkan deretan menu andalan bergambar di landing. */
  landingShowFeaturedMenu?: boolean;
  /** Urutan id menu untuk deretan menu andalan. Kosong = otomatis dari menu bergambar. */
  landingFeaturedMenuIds?: string[];
  /** Judul kartu ulasan Google. Kosong = "Beri ulasan di Google". */
  landingReviewTitle?: string;
  /** Catatan kaki di layar identitas pesanan. */
  landingFooterNote?: string;
  /** Foto custom untuk hero bergilir di landing (diunggah di Pengaturan). Maks 6. */
  landingHeroImages?: string[];
  /** Menu yang fotonya dipakai di hero bergilir, urut sesuai pilihan. Maks 6. */
  landingHeroMenuIds?: string[];
  landingPromos?: LandingPromo[];
  landingLinks?: LandingLink[];
  googleReviewText?: string;

  // Dapur & KDS Config
  orderTimeLimitMinutes?: number;
  // Urutan kategori di ticket KDS. Disimpan per cabang melalui profileOverrides.
  // Item di dalam kategori mengikuti urutan master menu/inventory.
  kdsCategoryOrder?: CategoryType[];
  soundNotificationsEnabled?: boolean;
  soundOrderBaru?: string;
  soundPesananMasuk?: string;
  soundPembayaranSukses?: string;
  soundWarning?: string;
  soundHighAlarm?: string;
  soundCustomerOrder?: string;
  /** Kenyaringan seluruh chime notifikasi, 0–100. Bawaan 60 agar tidak memekakkan. */
  soundVolume?: number;
  /** Suara robot menyebut nomor meja/platform saat pesanan pelanggan masuk (bawaan aktif). */
  voiceAnnouncementEnabled?: boolean;
  runningText?: string;

  // Karyawan & Shift Config
  shiftScheduleKitchen?: string;
  shiftScheduleCashier?: string;
  shiftScheduleStaff?: string;
  shiftScheduleAdmin?: string;
  latenessToleranceMinutes?: number;

  // GPS & Absensi Config
  gpsLatitude?: number;
  gpsLongitude?: number;
  gpsRadiusMeters?: number;
  maxGpsAccuracyMeters?: number;
  requireSelfiePhoto?: boolean;
  requireGpsActive?: boolean;
  isAttendanceEnabled?: boolean;
  isSelfOrderEnabled?: boolean;
  weeklyOffDays?: number[];
  weeklyOffNotice?: string;
  maxPinAttempts?: number;
  pinLockoutMinutes?: number;
  allowedSelfOrderTables?: string;

  // Terminal Kasir Config
  confirmBeforeSaveOrder?: boolean;
  confirmBeforePayment?: boolean;

  // Keuangan Config
  taxRatePercent: number;
  isTaxEnabled?: boolean;
  serviceChargePercent: number;
  isServiceChargeEnabled?: boolean;
  isManualDiscountEnabled?: boolean;
  roundingMode?: 'TERDEKAT' | 'KEATAS' | 'KEBAWAH';
  isRoundingEnabled?: boolean;
}

export interface AccessControlRule {
  role: UserRole;
  canAccessPOS: boolean;
  canAccessKDS: boolean;
  canAccessShift: boolean;
  canAccessInventory: boolean;
  canAccessAnalytics: boolean;
  canAccessSettings: boolean;
  canVoidOrder: boolean;
  canAccessAttendance?: boolean;
  canGiveDiscount?: boolean;
  canOpenDrawer?: boolean;
}

export interface LandingPromo {
  id: string;
  title: string;
  description?: string;
  badge?: string;
  imageUrl?: string;
  linkUrl?: string;
  active?: boolean;
}

export type LandingLinkType = 'INSTAGRAM' | 'TIKTOK' | 'WHATSAPP' | 'MAPS' | 'WEBSITE' | 'GOFOOD' | 'GRABFOOD' | 'SHOPEEFOOD' | 'OTHER';

export interface LandingLink {
  id: string;
  type: LandingLinkType;
  label?: string;
  url: string;
}
