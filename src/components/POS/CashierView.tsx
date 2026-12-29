import { summarizeTakeAway } from '../../utils/takeAway';
import React, { useState, useEffect, useRef } from 'react';
import { isGroupApplicable } from '../../utils/condimentUtils';
import { formatOrderLabel } from '../../utils/orderNumber';
import { needsStaffAcceptance } from '../../utils/orderIncomingRules';
import { buildFifoRankMap, formatFifoRank, shiftOfRecord, sortOrdersFifo, sortOrdersLatestActivity } from '../../utils/orderQueue';
import { optimizeCloudinaryImage } from '../../utils/imageUrl';
import { consolidateEquivalentOrderItems } from '../../utils/orderItemIdentity';
import { hasUnsavedOrderChanges, itemIdsOf, resolveBillSync, sameItemContent } from '../../utils/orderSync';
import { DISCOUNT_TYPE_LABELS, resolveDiscountType, SELECTABLE_DISCOUNT_TYPES } from '../../utils/discountType';
import {
  DEFAULT_MERCHANT_CUSTOMER_NAMES,
  ONLINE_MERCHANT_CHANNELS,
  ONLINE_MERCHANT_META,
  resolveOrderMerchantChannel,
} from '../../utils/merchantChannel';
import {
  Plus,
  Minus,
  Trash2,
  Receipt,
  Save,
  CreditCard,
  Utensils,
  ShoppingBag,
  Search,
  CheckCircle2,
  Clock,
  Printer,
  User,
  Hash,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  Filter,
  Grid2X2,
  FileText,
  MoreVertical,
  Percent,
  Bookmark,
  MessageSquare,
  Smartphone,
  Ban,
  Scissors,
  Bike
} from 'lucide-react';
import {
  MenuItem,
  Order,
  OrderItem,
  OrderType,
  OnlineMerchantChannel,
  CategoryType,
  RestaurantTable,
  UserAccount,
  CondimentGroup,
  Branch,
  Shift,
  DiscountType
} from '../../types/pos';
import { createRequestId } from '../../utils/requestId';
import { CondimentSelectionModal } from './CondimentSelectionModal';
import { SplitBillModal, type SplitBillRequest } from './SplitBillModal';

// Variant-safe cart consolidation. Only truly identical portions are merged.
const consolidateCartItems = consolidateEquivalentOrderItems;

// Ultra-Compact & Zoomed Emerald Green POS Menu Item Card Component
const POSMenuItemCard: React.FC<{
  item: MenuItem;
  isSelectedInCart?: boolean;
  onAddToCart: (item: MenuItem) => void;
  onOpenCondiments?: (item: MenuItem) => void;
  hasCondiments?: boolean;
  isPaidOrder?: boolean;
  /** Menu habis diketuk: buka daftar menu habis. */
  onSoldOut?: () => void;
}> = ({
  item,
  isSelectedInCart = false,
  onAddToCart,
  onOpenCondiments,
  hasCondiments = false,
  isPaidOrder = false,
  onSoldOut,
}) => {
  const isSoldOut = item.isAvailable === false && !item.isManualPrice;
  const [imgError, setImgError] = useState(false);

  const getCategoryTheme = (category: string) => {
    switch (category) {
      case 'BAKSO':
        return { bg: 'from-emerald-100 to-emerald-200', icon: '🍲' };
      case 'MIE AYAM':
        return { bg: 'from-emerald-100 to-emerald-200', icon: '🍜' };
      case 'MAKANAN':
        return { bg: 'from-emerald-100 to-emerald-200', icon: '🍱' };
      case 'TAMBAHAN':
        return { bg: 'from-emerald-500 to-emerald-700', icon: '🥟' };
      case 'KRIUK':
        return { bg: 'from-emerald-100 to-emerald-200', icon: '🥨' };
      case 'MINUMAN':
        return { bg: 'from-emerald-500 to-emerald-700', icon: '🥤' };
      case 'BUNDLING':
        return { bg: 'from-emerald-100 to-emerald-200', icon: '🎁' };
      default:
        return { bg: 'from-emerald-500 to-emerald-700', icon: '🍽️' };
    }
  };

  const theme = getCategoryTheme(item.category);
  const shouldTriggerCondiments = hasCondiments;

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isPaidOrder) return;
    if (isSoldOut) {
      onSoldOut?.();
      return;
    }
    if (shouldTriggerCondiments && onOpenCondiments) {
      onOpenCondiments(item);
    } else {
      onAddToCart(item);
    }
  };

  return (
    <div
      onClick={handleClick}
      aria-disabled={isPaidOrder || isSoldOut}
      title={isPaidOrder ? 'Pesanan lunas terkunci. Buat order baru untuk menambah menu.' : isSoldOut ? 'Menu habis. Ketuk untuk mengatur.' : undefined}
      className={`group relative flex flex-col overflow-hidden rounded-2xl border p-2.5 transition-all duration-200 select-none ${
        isPaidOrder
          ? 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-55 grayscale'
          : isSelectedInCart
          ? 'shadow-md border-[#059669]'
          : 'cursor-pointer border-slate-200 bg-white hover:border-[#059669] hover:shadow-sm'
      }`}
      style={
        isPaidOrder
          ? { background: '#F1F5F9', borderColor: '#E2E8F0' }
          : isSelectedInCart
          ? { background: '#F0FDF4', borderColor: '#059669' }
          : { background: '#ffffff', borderColor: '#E5E7EB' }
      }
    >
      {/* Product Image Container — Zoomed Photo & Prominent Presentation */}
      <div className="relative flex h-22 sm:h-26 lg:h-28 w-full shrink-0 items-center justify-center overflow-hidden rounded-xl bg-slate-50">
        {item.image && !imgError ? (
          <img
            src={optimizeCloudinaryImage(item.image, 420)}
            alt={item.name}
            referrerPolicy="no-referrer"
            loading="lazy"
            decoding="async"
            onError={() => setImgError(true)}
            className="h-full w-full object-cover scale-125 transition-transform duration-300 group-hover:scale-135"
          />
        ) : (
          <div className={`flex h-full w-full flex-col items-center justify-center bg-gradient-to-br p-2 text-center text-white ${theme.bg}`}>
            <span className="text-3xl">{theme.icon}</span>
            <span className="mt-0.5 text-[9px] font-bold uppercase tracking-widest opacity-80 line-clamp-1">{item.category}</span>
          </div>
        )}
        {isSoldOut && (
          <span className="absolute inset-0 flex items-center justify-center bg-white/70">
            <span className="rounded-full bg-amber-300 px-3 py-1 text-xs font-extrabold text-amber-950">Habis</span>
          </span>
        )}
      </div>

      {/* Product Details — Tight Gaps, Clean Spacing */}
      <div className="flex flex-1 flex-col gap-0.5 pt-1.5">
        <h3 className="line-clamp-2 text-[11px] sm:text-xs font-extrabold text-[#111827] leading-snug min-h-[28px]">
          {item.name}
        </h3>

        {/* PRICE IS ALWAYS EMERALD GREEN #047857 WITH INLINE STYLE */}
        <div className="text-xs sm:text-sm font-extrabold font-mono leading-none" style={{ color: '#047857' }}>
          {item.isManualPrice ? 'Input Harga Custom' : `Rp ${item.price.toLocaleString('id-ID')}`}
        </div>

        <div className="mt-auto flex items-center justify-between gap-1 pt-1">
          <span className="text-[10px] font-bold text-slate-400">
            Stok {item.stockCount !== undefined ? item.stockCount : '∞'}
          </span>

          <button
            type="button"
            disabled={isPaidOrder}
            onClick={handleClick}
            className="flex shrink-0 items-center justify-center h-6 w-6 rounded-full transition-all cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
            style={
              isPaidOrder
                ? { background: '#E2E8F0', color: '#94A3B8' }
                : isSelectedInCart
                ? { background: '#047857', color: '#ffffff' }
                : { background: '#F0FDF4', color: '#047857' }
            }
            title={isPaidOrder ? 'Pesanan lunas terkunci' : isSoldOut ? 'Menu habis' : shouldTriggerCondiments ? 'Pilih Isian & Topping' : 'Tambah ke Keranjang'}
          >
            <Plus className="h-3.5 w-3.5 stroke-[3]" style={{ color: isSelectedInCart ? '#ffffff' : '#047857' }} />
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * Keranjang yang ditinggal saat kasir pindah ke Shift, Meja, atau Laporan.
 * Hanya di memori tab ini (bukan penyimpanan browser), jadi hilang bila dimuat ulang.
 */
interface ParkedCart {
  branchId: string;
  userId: string;
  customerName: string;
  selectedTable: string;
  orderType: OrderType;
  merchantChannel?: OnlineMerchantChannel;
  merchantOrderCode: string;
  merchantGrossInput: string;
  cartItems: OrderItem[];
  discountValue: number;
  discountType: DiscountType;
  discountMode: 'PERCENT' | 'AMOUNT';
  taxValue: number;
  editingOrderId: string | null;
  baseOrder: Order | null;
  requestId: string;
}
let parkedCart: ParkedCart | null = null;

let handledTableRequestId = 0;

const normalizeTable = (value?: string) => String(value || '').trim().replace(/^0+(?=\d)/, '').toUpperCase();

interface CashierViewProps {
  menuItems: MenuItem[];
  orders: Order[];
  tables: RestaurantTable[];
  activeUser: UserAccount;
  // Nama staf BAKU untuk diskon Staff Eating. Nama yang diketik bebas membuat
  // 'rere' dan 'Rere' terhitung sebagai dua orang berbeda di laporan.
  staffNames?: string[];
  searchTerm: string;
  condimentGroups?: CondimentGroup[];
  onOpenCheckoutModal: (order: Partial<Order>) => void;
  // Promise<boolean>: true = tersimpan; false = gagal/ditolak. Keranjang hanya
  // dikosongkan setelah true agar input kasir tidak hilang saat server menolak.
  onSaveHoldOrder: (order: Order) => void | Promise<boolean | void>;
  /** false = server menolak; jendela void tetap terbuka. */
  onVoidOrder?: (orderId: string, reason: string) => void | Promise<boolean | void>;
  /** Terima self-order yang masih ditunggu pelanggan. */
  onAcceptOrder?: (order: Order) => void;
  acceptingOrderIds?: string[];
  /** Pisahkan sebagian porsi; mengembalikan tagihan barunya, atau null bila gagal. */
  onSplitOrder?: (request: SplitBillRequest) => Promise<Order | null>;
  onPrintPreBill: (order: Order) => void;
  onSelectExistingOrderToEdit: (order: Order) => void;
  onOpenTableModal?: () => void;
  /** Buka daftar menu habis (tab Menu di ikon meja). */
  onOpenMenuAvailability?: () => void;
  currentBranch: Branch;
  currentShift: Shift;
  isShiftStatusLoading?: boolean;
  headerElement?: React.ReactNode;
  onOpenShiftTab?: () => void;
  confirmBeforeSaveOrder?: boolean;
  confirmBeforePayment?: boolean;
  taxEnabled?: boolean;
  taxRatePercent?: number;
  manualDiscountEnabled?: boolean;
  tableSelectionRequest?: { tableNumber: string; requestId: number };
  paymentSuccessSignal?: { orderId: string; requestId: number };
}

export const CashierView: React.FC<CashierViewProps> = ({
  menuItems,
  orders,
  tables,
  activeUser,
  staffNames = [],
  searchTerm,
  condimentGroups,
  onOpenCheckoutModal,
  onSaveHoldOrder,
  onVoidOrder,
  onAcceptOrder,
  acceptingOrderIds = [],
  onSplitOrder,
  onPrintPreBill,
  onSelectExistingOrderToEdit,
  onOpenTableModal,
  onOpenMenuAvailability,
  currentBranch,
  currentShift,
  isShiftStatusLoading = false,
  headerElement,
  onOpenShiftTab,
  confirmBeforeSaveOrder = false,
  confirmBeforePayment = false,
  taxEnabled = false,
  taxRatePercent = 0,
  manualDiscountEnabled = true,
  tableSelectionRequest,
  paymentSuccessSignal
}) => {
  // Two-stage confirmation timer
  const [pendingConfirm, setPendingConfirm] = useState<'SAVE' | 'PAY' | null>(null);

  useEffect(() => {
    if (!pendingConfirm) return;
    const timer = window.setTimeout(() => setPendingConfirm(null), 4000);
    return () => window.clearTimeout(timer);
  }, [pendingConfirm]);

  // State for POS Queue Tab & Global Topping Saklar Switch
  const [queueTab, setQueueTab] = useState<'ACTIVE' | 'HISTORY'>('ACTIVE');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  // Saklar Topping/Condiment disimpan hanya untuk tab terminal saat ini.
  // Data operasional tidak boleh hidup di localStorage ketika mode cloud aktif;
  // self-order selalu menampilkan condiment apa pun status saklar ini.
  const [isCondimentsEnabled, setIsCondimentsEnabled] = useState<boolean>(() => {
    try { return sessionStorage.getItem('pos_cashier_condiments') !== 'off'; } catch { return true; }
  });
  const toggleCondiments = () => setIsCondimentsEnabled((prev) => {
    const next = !prev;
    try { sessionStorage.setItem('pos_cashier_condiments', next ? 'on' : 'off'); } catch { /* storage tak tersedia */ }
    return next;
  });

  // Active Order Builder State. Keranjang yang ditinggal pindah tab dilanjutkan.
  const [parked] = useState(() => (
    parkedCart && parkedCart.branchId === currentBranch.id && parkedCart.userId === activeUser.id ? parkedCart : null
  ));
  const [customerName, setCustomerName] = useState<string>(parked?.customerName ?? 'Guest');
  const [selectedTable, setSelectedTable] = useState<string>(parked?.selectedTable ?? '-');
  const [orderType, setOrderType] = useState<OrderType>(parked?.orderType ?? 'DINE_IN');
  const [merchantChannel, setMerchantChannel] = useState<OnlineMerchantChannel | undefined>(parked?.merchantChannel);
  const [merchantOrderCode, setMerchantOrderCode] = useState<string>(parked?.merchantOrderCode ?? '');
  const [merchantGrossInput, setMerchantGrossInput] = useState<string>(parked?.merchantGrossInput ?? '');
  const [cartItems, setCartItems] = useState<OrderItem[]>(parked?.cartItems ?? []);
  const [discountValue, setDiscountValue] = useState<number>(parked?.discountValue ?? 0);
  const [discountType, setDiscountType] = useState<DiscountType>(parked?.discountType ?? 'NONE');
  // Diskon bisa PERSEN (%) atau NOMINAL rupiah. Alasan diskon disimpan eksplisit
  // agar laporan tidak menebak kategori berdasarkan besar potongannya.
  const [discountMode, setDiscountMode] = useState<'PERCENT' | 'AMOUNT'>(parked?.discountMode ?? 'PERCENT');
  const configuredTaxPercent = taxEnabled ? Math.max(0, Math.min(100, Number(taxRatePercent) || 0)) : 0;
  const [taxValue, setTaxValue] = useState<number>(parked?.taxValue ?? configuredTaxPercent);
  const [currentEditingOrderId, setCurrentEditingOrderId] = useState<string | null>(parked?.editingOrderId ?? null);
  // Versi server yang menjadi dasar keranjang ini; lihat resolveBillSync.
  const baseOrderRef = useRef<Order | null>(parked?.baseOrder ?? null);
  const [splitTarget, setSplitTarget] = useState<Order | null>(null);
  const [billNotice, setBillNotice] = useState<{ text: string; conflict: boolean } | null>(null);
  const [leavePrompt, setLeavePrompt] = useState<{ proceed: () => void } | null>(null);
  const [isVoiding, setIsVoiding] = useState(false);
  // Hanya berpengaruh di layar kecil: antrean di bawah 1024px, keranjang di bawah 768px.
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isVoidModalOpen, setIsVoidModalOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');

  // Condiment Selection Modal State
  const [activeItemForCondiment, setActiveItemForCondiment] = useState<MenuItem | null>(null);
  const [isCondimentModalOpen, setIsCondimentModalOpen] = useState<boolean>(false);
  const [manualItemSource, setManualItemSource] = useState<MenuItem | null>(null);
  const [manualItemDraft, setManualItemDraft] = useState({ name: '', price: '', notes: '' });

  const categories = [
    { id: 'ALL', label: 'Semua' },
    { id: 'BAKSO', label: 'Bakso' },
    { id: 'MIE AYAM', label: 'Mie Ayam' },
    { id: 'MAKANAN', label: 'Makanan' },
    { id: 'TAMBAHAN', label: 'Tambahan' },
    { id: 'KRIUK', label: 'Kriuk' },
    { id: 'MINUMAN', label: 'Minuman' }
  ];

  // Current loaded order check (for Paid / Read-Only handling)
  const currentEditingOrder = orders.find((o) => o.id === currentEditingOrderId);
  const loadedStatus = String(currentEditingOrder?.status || '').toUpperCase();
  const isLoadedPaid = currentEditingOrder?.paymentStatus === 'PAID';
  const isLoadedClosed = loadedStatus === 'CANCELLED' || (loadedStatus === 'COMPLETED' && isLoadedPaid);
  const isLoadedPaidActive = currentEditingOrder?.paymentStatus === 'PAID' && !isLoadedClosed; // LUNAS, menunggu diselesaikan
  // Order terkunci (tidak bisa diedit/bayar ulang) bila sudah dibayar atau selesai.
  const isPaidOrder = Boolean(currentEditingOrder && (isLoadedPaidActive || isLoadedClosed));
  const isShiftActiveForCurrentContext = currentShift.status === 'OPEN' && currentShift.branchId === currentBranch.id;

  useEffect(() => {
    if (!currentEditingOrderId) setTaxValue(configuredTaxPercent);
  }, [configuredTaxPercent, currentEditingOrderId]);

  useEffect(() => {
    if (!manualDiscountEnabled) {
      setDiscountValue(0);
      setDiscountType('NONE');
    }
  }, [manualDiscountEnabled]);

  // Gerbang "shift terkunci" DIPINDAH ke bawah (sebelum return utama) supaya
  // TIDAK ada early-return sebelum hook — early-return di sini menyebabkan jumlah
  // hook berubah saat status shift berubah -> React error #310 (crash POS).

  // Filtered Menu Items
  const filteredMenu = menuItems.filter((item) => {
    const matchesCat = selectedCategory === 'ALL' || item.category === selectedCategory;
    const matchesSearch = !searchTerm || item.name.toLowerCase().includes(searchTerm.toLowerCase()) || item.category.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesCat && matchesSearch;
  });

  // Handlers for Table Selection & Customer Name
  const handleCustomerNameChange = (name: string) => {
    if (isPaidOrder) return;
    setCustomerName(name);
  };

  const handleSelectTable = (tblNum: string) => {
    if (isPaidOrder) return;
    setSelectedTable(tblNum);
  };

  const handleSelectOrderTypeMode = (nextType: OrderType) => {
    if (isPaidOrder) return;
    setMerchantChannel(undefined);
    setMerchantOrderCode('');
    setMerchantGrossInput('');
    setOrderType(nextType);
    if (nextType === 'TAKE_AWAY') setSelectedTable('-');
    setCustomerName((prev) => (
      DEFAULT_MERCHANT_CUSTOMER_NAMES.has(prev.trim().toLowerCase()) ? 'Guest' : prev
    ));
  };

  const handleSelectMerchantMode = (nextMerchant: OnlineMerchantChannel | undefined) => {
    if (isPaidOrder) return;
    if (!nextMerchant) {
      setMerchantChannel(undefined);
      setMerchantOrderCode('');
      setMerchantGrossInput('');
      setCustomerName((prev) => (
        DEFAULT_MERCHANT_CUSTOMER_NAMES.has(prev.trim().toLowerCase()) ? 'Guest' : prev
      ));
      return;
    }
    const meta = ONLINE_MERCHANT_META[nextMerchant];
    setMerchantChannel(nextMerchant);
    // Order online merchant selalu dipaketkan bawa pulang agar stok kemasan otomatis ikut terpotong.
    setOrderType('TAKE_AWAY');
    setSelectedTable('-');
    setCustomerName((prev) => {
      const normalized = prev.trim().toLowerCase();
      if (!normalized || normalized === 'guest' || DEFAULT_MERCHANT_CUSTOMER_NAMES.has(normalized)) {
        return meta.defaultCustomerName;
      }
      return prev;
    });
  };

  // Cart Handlers — Consolidates identical items into a single row with combined quantity (2x, 3x)
  const handleAddToCart = (item: MenuItem, selectedCondiments?: { groupName: string; options: string[] }[]) => {
    if (isPaidOrder) return;

    setCartItems((prevItems) => {
      const newItem: OrderItem = {
        id: 'cart-' + Date.now() + Math.random().toString(36).substring(2, 4),
        menuId: item.id,
        menuName: item.name,
        price: item.price,
        quantity: 1,
        category: item.category,
        selectedCondiments: selectedCondiments
      };
      return consolidateCartItems([...prevItems, newItem]);
    });
  };

  const handleUpdateQuantity = (itemId: string, delta: number) => {
    if (isPaidOrder) return;

    setCartItems((prevItems) => {
      return prevItems
        .map((item) => {
          if (item.id === itemId) {
            const newQty = item.quantity + delta;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as OrderItem[];
    });
  };

  const handleUpdateNotes = (itemId: string, notes: string) => {
    if (isPaidOrder) return;
    setCartItems((prevItems) =>
      prevItems.map((item) => (item.id === itemId ? { ...item, notes } : item))
    );
  };

  const handleClearCart = () => {
    setCartItems([]);
    setCustomerName('Guest');
    setSelectedTable('-');
    setMerchantChannel(undefined);
    setMerchantOrderCode('');
    setMerchantGrossInput('');
    setDiscountValue(0);
    setDiscountType('NONE');
    setTaxValue(configuredTaxPercent);
    setCurrentEditingOrderId(null);
    baseOrderRef.current = null;
    setBillNotice(null);
    setIsCartOpen(false);
  };

  // Setelah pembayaran sukses di App.tsx, kosongkan keranjang agar kasir
  // tidak bisa membayar ulang keranjang yang sama (mencegah order dobel).
  // Hanya dikosongkan bila keranjang saat ini memang milik order yang baru
  // dibayar (order baru: currentEditingOrderId masih null; order yang sedang
  // di-edit: id-nya cocok) — agar tidak menghapus draft order lain yang mungkin
  // sudah mulai disusun kasir.
  useEffect(() => {
    if (!paymentSuccessSignal) return;
    if (!currentEditingOrderId || currentEditingOrderId === paymentSuccessSignal.orderId) {
      handleClearCart();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentSuccessSignal]);

  // Dibuka dari lonceng "Pesanan masuk": muat pesanan itu ke kasir begitu
  // datanya tersedia (setelah pindah tab, daftar pesanan bisa baru termuat).
  const [pendingOpenOrderId, setPendingOpenOrderId] = useState<string | null>(null);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id === 'string' && id) setPendingOpenOrderId(id);
    };
    window.addEventListener('pos:open-order', onOpen);
    return () => window.removeEventListener('pos:open-order', onOpen);
  }, []);
  useEffect(() => {
    if (!pendingOpenOrderId) return;
    const target = orders.find((order) => order.id === pendingOpenOrderId);
    if (!target) return;
    setPendingOpenOrderId(null);
    requestLeave(() => handleLoadExistingOrder(target), target.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingOpenOrderId, orders]);

  const handleLoadExistingOrder = (order: Order, isRefresh = false) => {
    baseOrderRef.current = order;
    setBillNotice(null);
    setIsQueueOpen(false);
    if (!isRefresh) setIsCartOpen(true);
    setCurrentEditingOrderId(order.id);
    setCartItems(consolidateCartItems(order.items || []));
    setCustomerName(order.customerName || 'Guest');
    const loadedMerchant = resolveOrderMerchantChannel(order);
    setMerchantChannel(loadedMerchant);
    setMerchantOrderCode(order.merchantOrderCode || '');
    setMerchantGrossInput(
      loadedMerchant && order.merchantGrossTotal && order.merchantGrossTotal > 0
        ? String(order.merchantGrossTotal)
        : '',
    );
    setSelectedTable(!loadedMerchant && order.tableNumber && order.tableNumber !== '-' ? order.tableNumber : '-');
    setOrderType(loadedMerchant ? 'TAKE_AWAY' : (order.type || 'DINE_IN'));
    // order.discount tersimpan sebagai NOMINAL rupiah, jadi muat sebagai mode
    // AMOUNT (sebelumnya dibaca sebagai persen -> nilai diskon jadi salah).
    setDiscountMode('AMOUNT');
    setDiscountValue(order.discount || 0);
    setDiscountType(resolveDiscountType(order));
    const taxableBase = Math.max(0, Number(order.subtotal || 0) - Number(order.discount || 0));
    setTaxValue(taxableBase > 0 && Number(order.tax || 0) > 0 ? Math.round((Number(order.tax || 0) / taxableBase) * 10000) / 100 : configuredTaxPercent);
    // Saklar Topping TIDAK diubah saat memuat order lama — ini preferensi kasir,
    // bukan properti per-order, supaya tetap stabil.
    if (!isRefresh) onSelectExistingOrderToEdit(order);
  };

  // Quick Table is an operational shortcut, not a dead-end modal. If the
  // selected table owns an open bill, load that bill; otherwise prepare a new
  // dine-in order with the requested table already selected.
  useEffect(() => {
    if (!tableSelectionRequest) return;
    const normalized = tableSelectionRequest.tableNumber.trim().replace(/^0+(?=\d)/, '');
    const existing = orders.find((order) => {
      const orderTable = String(order.tableNumber || '').trim().replace(/^0+(?=\d)/, '');
      // Samakan dengan isOrderClosed(): LUNAS = tagihan meja itu sudah tutup.
      // Aturan lama (COMPLETED *dan* PAID) membuat ketukan Quick Table memuat
      // ulang tagihan yang sudah dibayar selama dapur belum menandai COMPLETED,
      // bukan membuka order baru untuk tamu berikutnya.
      const closed = String(order.status || '').toUpperCase() === 'CANCELLED'
        || String(order.paymentStatus || '').toUpperCase() === 'PAID';
      return !closed && orderTable === normalized;
    });
    // Permintaan lama tidak diulang saat layar kasir dibuka lagi.
    if (tableSelectionRequest.requestId <= handledTableRequestId) return;
    handledTableRequestId = tableSelectionRequest.requestId;
    requestLeave(() => {
      if (existing) {
        handleLoadExistingOrder(existing);
        return;
      }
      handleClearCart();
      setOrderType('DINE_IN');
      setSelectedTable(tableSelectionRequest.tableNumber);
    }, existing?.id);
  }, [tableSelectionRequest?.requestId]);

  // Condiments Trigger Modal Handler
  const handleOpenCondimentModal = (item: MenuItem) => {
    if (isPaidOrder) return;
    setActiveItemForCondiment(item);
    setIsCondimentModalOpen(true);
  };

  const handleOpenManualItem = (item: MenuItem) => {
    if (isPaidOrder) return;
    setManualItemSource(item);
    setManualItemDraft({ name: item.name, price: item.price ? String(item.price) : '', notes: '' });
  };

  const handleConfirmManualItem = () => {
    if (isPaidOrder) return;
    if (!manualItemDraft.name.trim() || Number(manualItemDraft.price) <= 0) return;
    setCartItems((prev) => consolidateCartItems([
      ...prev,
      {
        id: 'cart-manual-' + Date.now(),
        menuId: manualItemSource?.id || 'manual-' + Date.now(),
        menuName: manualItemDraft.name.trim(),
        price: Number(manualItemDraft.price),
        quantity: 1,
        category: manualItemSource?.category || 'TAMBAHAN',
        notes: manualItemDraft.notes.trim() || undefined
      }
    ]));
    setManualItemSource(null);
  };

  // Calculation Math Audit — Sum, Discount, Tax, Total
  const subtotal = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const discountAmount = Math.min(
    subtotal,
    discountMode === 'AMOUNT' ? Math.max(0, discountValue) : (subtotal * discountValue) / 100,
  );
  const taxAmount = Math.round(((subtotal - discountAmount) * taxValue) / 100);
  const menuBaseTotal = Math.max(0, subtotal - discountAmount + taxAmount);
  const parsedMerchantGross = merchantChannel ? Math.floor(Number(merchantGrossInput) || 0) : 0;
  const total = merchantChannel && parsedMerchantGross > 0 ? parsedMerchantGross : menuBaseTotal;

  // Order masuk Riwayat hanya bila SUDAH SELESAI (dapur menyelesaikan / kasir
  // menekan "Selesai Pesanan") atau dibatalkan. Order yang baru dibayar (LUNAS)
  // tetap di antrean aktif dalam keadaan terkunci — kasir belum bisa mengedit,
  // tetapi masih terlihat sampai pesanannya benar-benar diselesaikan.
  const isOrderPaid = (o: Order) => String(o.paymentStatus || '').toUpperCase() === 'PAID';
  // KUNCI ANTI-KLIK-GANDA. Wajib pakai ref, bukan state: update state React
  // asinkron, sehingga dua ketukan dalam satu frame (lazim di layar sentuh,
  // terlebih saat jaringan lambat dan tombol belum sempat ter-disable) sama-sama
  // lolos dan membuat DUA pesanan untuk satu input kasir.
  // KUNCI IDEMPOTENSI ORDER BARU. Server memakai ulang baris yang sama untuk
  // client_request_id yang sama, sehingga percobaan ulang setelah jaringan putus
  // -- request sebenarnya berhasil tetapi jawabannya hilang -- mendarat di order
  // yang sama, bukan membuat order kedua.
  //
  // Reset DIGERAKKAN OLEH STATE keranjang, bukan oleh callback pembersihan:
  // reset yang terlewat akan melebur dua transaksi menjadi satu dan omzet hilang
  // diam-diam. Keranjang kosong adalah satu-satunya penanda bahwa bill sebelumnya
  // benar-benar selesai, dan penanda itu tidak bisa gagal terpanggil.
  const newOrderRequestIdRef = React.useRef(parked?.requestId || '');
  useEffect(() => {
    if (cartItems.length === 0) newOrderRequestIdRef.current = '';
  }, [cartItems.length]);
  // Dibuat saat benar-benar dibutuhkan (di dalam event handler, bukan saat render).
  const ensureNewOrderRequestId = () => {
    if (!newOrderRequestIdRef.current) newOrderRequestIdRef.current = createRequestId();
    return newOrderRequestIdRef.current;
  };

  const submitLockRef = React.useRef(0);
  const acquireSubmitLock = () => {
    const now = Date.now();
    if (now - submitLockRef.current < 1500) return false;
    submitLockRef.current = now;
    return true;
  };

  // Sudah dibayar = urusan kasir selesai, keluar dari antrean aktif. Sebelumnya
  // harus COMPLETED *dan* lunas, sehingga order lunas yang status dapurnya
  // berhenti di READY menggantung di antrean aktif tanpa batas waktu.
  const isOrderClosed = (o: Order) => {
    const st = String(o.status || '').toUpperCase();
    return st === 'CANCELLED' || isOrderPaid(o);
  };

  // `orders` sudah dibatasi ke SHIFT BERJALAN dari App (prop shiftOrders), jadi
  // antrean & riwayat kasir otomatis mulai dari 0 tiap buka shift baru. Riwayat
  // lengkap lintas shift ada di menu Laporan.
  const activeHoldOrders = sortOrdersFifo(orders.filter((o) => !isOrderClosed(o)));
  const historyShiftOrders = sortOrdersLatestActivity(orders.filter(
    (order) => isOrderClosed(order) && shiftOfRecord(order) === currentShift.id,
  ));
  const displayedOrders = queueTab === 'ACTIVE' ? activeHoldOrders : historyShiftOrders;
  const activeFifoRanks = buildFifoRankMap(activeHoldOrders);

  const queueListToRender = displayedOrders;

  const cartTakeAway = summarizeTakeAway({
    type: orderType,
    merchantChannel,
    paymentMethod: undefined,
    notes: currentEditingOrder?.notes,
    items: cartItems,
  });

  const buildCurrentOrderDraft = (): Partial<Order> => ({
    id: currentEditingOrderId || `ord-${Date.now().toString().slice(-6)}`,
    // Hanya untuk order BARU. Order yang sudah tersimpan memakai id UUID-nya
    // sendiri sebagai kunci, dan itu sudah berfungsi sejak semula.
    clientRequestId: currentEditingOrderId ? undefined : ensureNewOrderRequestId(),
    orderNumber: currentEditingOrder?.orderNumber || `POS-${Date.now().toString().slice(-4)}`,
    branchId: currentBranch.id,
    shiftId: currentShift.id,
    customerName,
    notes: currentEditingOrder?.notes,
    tableNumber: !merchantChannel && selectedTable !== '-' && selectedTable.trim() !== '' ? selectedTable.trim() : undefined,
    type: merchantChannel ? 'TAKE_AWAY' : orderType,
    merchantChannel,
    merchantOrderCode: merchantChannel && merchantOrderCode.trim() ? merchantOrderCode.trim() : undefined,
    merchantGrossTotal: merchantChannel && parsedMerchantGross > 0 ? parsedMerchantGross : undefined,
    paymentMethod: merchantChannel ? merchantChannel : currentEditingOrder?.paymentMethod,
    status: currentEditingOrder?.status || 'NEW',
    paymentStatus: currentEditingOrder?.paymentStatus || 'UNPAID',
    items: cartItems,
    subtotal,
    discount: discountAmount,
    discountType: discountAmount > 0 ? (discountType === 'NONE' ? 'PROMO' : discountType) : 'NONE',
    tax: taxAmount,
    total,
    createdAt: currentEditingOrder?.createdAt || new Date().toISOString(),
    cashierName: activeUser.name,
    condimentsEnabled: isCondimentsEnabled,
    expectedItemIds: currentEditingOrderId && baseOrderRef.current ? itemIdsOf(baseOrderRef.current.items) : undefined,
  });

  // Bill yang sedang terbuka berubah di server (tamu menambah dari HP, atau
  // tablet lain menyimpannya). Jangan pernah menimpa perubahan itu.
  useEffect(() => {
    const base = baseOrderRef.current;
    if (!currentEditingOrder || !base || base.id !== currentEditingOrder.id) return;
    const sync = resolveBillSync(base, cartItems, hasUnsavedOrderChanges(buildCurrentOrderDraft(), base), currentEditingOrder);
    if (sync.kind === 'NONE') return;
    const describe = (items: OrderItem[]) => items.map((item) => `${item.quantity}× ${item.menuName}`).join(', ');
    if (sync.kind === 'CONFLICT') {
      setBillNotice({ conflict: true, text: 'Pesanan ini diubah dari perangkat lain. Muat ulang, lalu ulangi perubahan Anda.' });
      return;
    }
    if (sync.kind === 'RELOAD') {
      handleLoadExistingOrder(currentEditingOrder, true);
      setBillNotice({ conflict: false, text: sync.added.length ? `Baru ditambahkan: ${describe(sync.added)}` : 'Isi pesanan diperbarui dari server.' });
      return;
    }
    baseOrderRef.current = currentEditingOrder;
    if (sync.kind === 'MERGE') {
      setCartItems((prev) => consolidateCartItems([...prev, ...sync.added]));
      setBillNotice({ conflict: false, text: `Baru ditambahkan: ${describe(sync.added)}. Ubahan Anda tetap ada.` });
    } else {
      setBillNotice(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEditingOrder]);

  // Apakah ada ubahan yang akan hilang? Sengaja tidak membandingkan total agar
  // pembulatan diskon/pajak tidak memunculkan peringatan palsu.
  const hasUnsavedWork = () => {
    if (isPaidOrder) return false;
    const base = baseOrderRef.current;
    if (!currentEditingOrderId || !base) return cartItems.length > 0;
    return !sameItemContent(cartItems, base.items)
      || (customerName || 'Guest') !== (base.customerName || 'Guest')
      || (!merchantChannel && normalizeTable(selectedTable).replace('-', '') !== normalizeTable(base.tableNumber).replace('-', ''));
  };
  const requestLeave = (proceed: () => void, targetOrderId?: string) => {
    if ((targetOrderId && targetOrderId === currentEditingOrderId) || !hasUnsavedWork()) proceed();
    else setLeavePrompt({ proceed });
  };

  // Simpan keranjang di memori saat layar kasir ditinggal pindah tab.
  const parkRef = useRef<ParkedCart | null>(null);
  parkRef.current = cartItems.length > 0 ? {
    branchId: currentBranch.id, userId: activeUser.id, customerName, selectedTable, orderType, merchantChannel,
    merchantOrderCode, merchantGrossInput, cartItems, discountValue, discountType, discountMode, taxValue,
    editingOrderId: currentEditingOrderId, baseOrder: baseOrderRef.current, requestId: newOrderRequestIdRef.current,
  } : null;
  useEffect(() => {
    parkedCart = null;
    return () => { parkedCart = parkRef.current; };
  }, []);

  const typedTable = !merchantChannel && orderType === 'DINE_IN' && selectedTable !== '-' ? normalizeTable(selectedTable) : '';
  const otherBillOnTable = typedTable && !isPaidOrder
    ? activeHoldOrders.find((order) => order.id !== currentEditingOrderId && normalizeTable(order.tableNumber) === typedTable
      // Tagihan yang dipisah memang semeja dengan asalnya.
      && !(currentEditingOrder && (currentEditingOrder.isSplitBill || order.isSplitBill)))
    : undefined;
  const tableWarning = !typedTable || isPaidOrder ? ''
    : tables.length > 0 && !tables.some((table) => normalizeTable(table.number) === typedTable) ? `Meja ${selectedTable} tidak terdaftar`
    : otherBillOnTable ? `Meja ${selectedTable} masih punya tagihan ${otherBillOnTable.customerName || 'Guest'}` : '';
  const cartQuantity = cartItems.reduce((sum, item) => sum + item.quantity, 0);

  // Gerbang shift: dirender SETELAH semua hook dipanggil (mencegah React #310).
  if (!isShiftActiveForCurrentContext) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[#F8FAFC]">
        {headerElement}
        <div className="flex flex-1 items-center justify-center select-none">
          <div className="rounded-2xl border border-slate-200 bg-white px-7 py-5 text-center shadow-sm">
            <p className="font-extrabold text-xs md:text-sm tracking-widest uppercase text-slate-600">
              {isShiftStatusLoading ? 'MEMASTIKAN STATUS SHIFT…' : 'POS TERKUNCI – BUKA SHIFT DULU'}
            </p>
            {!isShiftStatusLoading && onOpenShiftTab && (
              <button type="button" onClick={onOpenShiftTab} className="ui-button ui-button-primary mt-3 px-4 py-2 text-xs">Buka halaman shift</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-[#F8FAFC] font-sans select-none text-[#111827]">
      {/* Clone header element with orderType, merchantChannel, onSelectOrderType, onClearCart, isCondimentsEnabled */}
      {React.isValidElement(headerElement)
        ? React.cloneElement(headerElement as React.ReactElement<any>, {
            orderType,
            merchantChannel,
            onSelectOrderType: isPaidOrder ? () => undefined : handleSelectOrderTypeMode,
            onSelectMerchantChannel: isPaidOrder ? () => undefined : handleSelectMerchantMode,
            onClearCart: () => requestLeave(handleClearCart),
            isCondimentsEnabled,
            onToggleCondiments: isPaidOrder ? () => undefined : toggleCondiments
          })
        : headerElement}

      <div className="flex flex-1 flex-col md:flex-row min-h-0 overflow-hidden p-3 md:p-4 gap-3">
        {/* Left Side Container (Queue + Menu Catalog) */}
        <div className="flex flex-1 min-w-0 min-h-0 gap-3">
          
          {/* 1. LEFT PANEL: ANTREAN POS (Active Orders Queue Sidebar matching Emerald Green Mockup) */}
          {isQueueOpen && <div aria-hidden="true" onClick={() => setIsQueueOpen(false)} className="fixed inset-0 z-[84] bg-slate-950/40 lg:hidden" />}
          <div className={`${isQueueOpen ? 'fixed inset-y-0 left-0 z-[85] flex w-[88vw] max-w-sm rounded-r-2xl' : 'hidden rounded-2xl'} shrink-0 flex-col overflow-hidden border border-slate-200 bg-white p-3.5 shadow-sm lg:static lg:z-auto lg:flex lg:w-64 lg:rounded-2xl`}>
            {/* Panel Title Header */}
            <div className="flex items-center justify-between gap-2 pb-2">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-xl text-white flex items-center justify-center shadow-sm" style={{ background: '#047857' }}>
                  <FileText className="w-4 h-4 text-white" />
                </div>
                <h2 className="text-sm font-extrabold text-[#111827]">Antrian POS</h2>
              </div>
              <button
                type="button"
                onClick={() => requestLeave(() => { handleClearCart(); setIsQueueOpen(false); })}
                className="flex min-h-9 items-center justify-center gap-1 rounded-lg bg-emerald-700 px-2 py-1.5 text-[10px] font-extrabold text-white transition-colors hover:bg-emerald-800"
              >
                <Plus className="h-3 w-3 stroke-[3]" />
                <span>Order Baru</span>
              </button>
            </div>

            {/* Segmented Queue Switcher (Renamed 'Shift' to 'Riwayat' as requested) */}
            <div className="flex items-center rounded-full bg-slate-100 p-1 mb-3">
              <button
                type="button"
                onClick={() => setQueueTab('ACTIVE')}
                className="flex-1 rounded-full py-1.5 text-center text-xs font-extrabold transition-all cursor-pointer"
                style={
                  queueTab === 'ACTIVE'
                    ? { background: '#ffffff', color: '#047857', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }
                    : { color: '#64748B' }
                }
              >
                Aktif ({activeHoldOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setQueueTab('HISTORY')}
                className="flex-1 rounded-full py-1.5 text-center text-xs font-extrabold transition-all cursor-pointer"
                style={
                  queueTab === 'HISTORY'
                    ? { background: '#ffffff', color: '#047857', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }
                    : { color: '#64748B' }
                }
              >
                Riwayat ({historyShiftOrders.length})
              </button>
            </div>

            {/* Order Cards List — Ultra Compact & High-Density Sleek Queue Cards */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5 scrollbar-thin">
              {queueListToRender.length === 0 && (
                <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400 gap-1.5 select-none">
                  <Receipt className="w-7 h-7 text-slate-300" />
                  <p className="text-[11px] font-bold">
                    {queueTab === 'ACTIVE' ? 'Belum ada pesanan aktif' : 'Belum ada riwayat pesanan'}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {queueTab === 'ACTIVE' ? 'Pesanan baru akan muncul di sini' : 'Pesanan selesai/batal muncul di sini'}
                  </p>
                </div>
              )}
              {queueListToRender.map((order) => {
                const isSelected = currentEditingOrderId === order.id;
                const paid = isOrderPaid(order);
                const closed = isOrderClosed(order);
                const kitchenDone = String(order.status).toUpperCase() === 'COMPLETED';
                const locked = paid || closed; // Terkunci: tidak bisa diedit lagi
                const originShiftId = order.createdShiftId || order.shiftId;
                const isCarryOver = Boolean(
                  originShiftId && currentShift.id && originShiftId !== currentShift.id
                  && new Date(order.createdAt).getTime() < new Date(currentShift.startTime).getTime()
                );
                const waitingAccept = Boolean(onAcceptOrder) && needsStaffAcceptance(order);
                // Status pill: SELESAI (hijau tua), LUNAS (abu-abu, menunggu dapur),
                // atau BELUM BAYAR (masih bisa dibayar/diedit).
                const statusLabel = closed
                  ? (String(order.status).toUpperCase() === 'CANCELLED' ? 'BATAL' : 'SELESAI')
                  : kitchenDone ? 'SIAP · TAGIH' : paid ? 'LUNAS · DAPUR' : waitingAccept ? 'BELUM DITERIMA' : 'BELUM BAYAR';
                const statusStyle = closed
                  ? { background: '#F1F5F9', color: '#475569', borderColor: '#CBD5E1' }
                  : kitchenDone || waitingAccept
                  ? { background: '#FFF7ED', color: '#C2410C', borderColor: '#FDBA74' }
                  : paid
                  ? { background: '#F1F5F9', color: '#64748B', borderColor: '#CBD5E1' }
                  : { background: '#DCFCE7', color: '#166534', borderColor: '#86EFAC' };
                const orderSeqNum = formatOrderLabel(order, orders);
                const tableDisplay = order.tableNumber && order.tableNumber !== '-' ? order.tableNumber : '-';
                const fifoRank = queueTab === 'ACTIVE' ? (activeFifoRanks.get(order.id) || 0) : 0;
                const fifoLabel = fifoRank ? formatFifoRank(fifoRank, activeHoldOrders.length) : '';

                return (
                  <div
                    key={order.id}
                    onClick={() => requestLeave(() => handleLoadExistingOrder(order), order.id)}
                    className={`group relative rounded-xl border p-2 transition-all cursor-pointer space-y-1 border-l-4 shadow-2xs ${
                      locked ? '' : 'hover:border-[#059669]'
                    } ${isSelected ? 'ring-2 ring-[#047857]/30 border-[#059669]' : ''}`}
                    style={
                      isSelected
                        ? { background: '#ECFDF5', borderColor: '#059669', borderLeftColor: '#047857' }
                        : locked
                        ? { background: '#F8FAFC', borderColor: '#E5E7EB', borderLeftColor: '#94A3B8', opacity: 0.85 }
                        : { background: '#ffffff', borderColor: '#E5E7EB', borderLeftColor: '#059669' }
                    }
                    title={locked ? 'Pesanan terkunci — sudah dibayar / selesai' : undefined}
                  >
                    {/* Identitas dan satu status utama dipisahkan agar tidak bertumpuk. */}
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {queueTab === 'ACTIVE' && fifoLabel && (
                          <span className="shrink-0 rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[8px] font-black tracking-wide text-white" title="Urutan FIFO berdasarkan waktu masuk">
                            FIFO {fifoLabel}
                          </span>
                        )}
                        {order.source === 'SELF_ORDER' && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-sky-50 text-sky-700" title="Pesanan dari HP customer">
                            <Smartphone className="h-3 w-3" />
                          </span>
                        )}
                        <span className={`shrink-0 font-mono text-xs font-black ${locked ? 'text-slate-500' : 'text-[#111827]'}`}>
                          {orderSeqNum}
                        </span>
                      </div>
                      <span className="shrink-0 rounded-md border px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wide" style={statusStyle} title={statusLabel}>
                        {statusLabel}
                      </span>
                    </div>

                    <div className="flex min-w-0 items-center justify-between gap-1.5">
                      <span className={`min-w-0 truncate text-[10px] font-black ${locked ? 'text-slate-500' : 'text-slate-800'}`} title={order.customerName || 'Guest'}>
                        {order.customerName || 'Guest'}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {isCarryOver && (
                          <span className="rounded-md border border-amber-200 bg-amber-50 px-1 py-0.5 text-[7px] font-black uppercase text-amber-700" title="Order dari shift sebelumnya">Shift lalu</span>
                        )}
                        <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-black ${locked ? 'border-slate-200 bg-slate-100 text-slate-500' : 'border-emerald-200 bg-emerald-100/80 text-[#047857]'}`}>
                          {(() => {
                            const ordMerchant = resolveOrderMerchantChannel(order);
                            if (ordMerchant) {
                              const mMeta = ONLINE_MERCHANT_META[ordMerchant];
                              return order.merchantOrderCode
                                ? `${mMeta.shortLabel} · ${order.merchantOrderCode}`
                                : mMeta.shortLabel;
                            }
                            if (order.type === 'TAKE_AWAY') return 'TAKE AWAY';
                            const partial = summarizeTakeAway(order).quantity;
                            return `Meja ${tableDisplay}${partial > 0 ? ` · ${partial} TA` : ''}`;
                          })()}
                        </span>
                      </div>
                    </div>

                    {/* Line 2: Items count, Total Price, Aksi (Selesai / Cetak) */}
                    <div className="flex items-center justify-between pt-1 border-t border-slate-100 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-500 text-[10px]">
                          {order.items?.reduce((sum, item) => sum + item.quantity, 0) || 0} item
                        </span>
                        <span className={`font-black font-mono ${locked ? 'text-slate-500' : 'text-[#111827]'}`}>
                          Rp {(order.total || 0).toLocaleString('id-ID')}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {waitingAccept && (
                          <button
                            type="button"
                            disabled={acceptingOrderIds.includes(order.id)}
                            onClick={(e) => { e.stopPropagation(); onAcceptOrder?.(order); }}
                            className="min-h-8 rounded-md bg-emerald-600 px-2.5 text-[11px] font-extrabold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
                          >
                            Terima
                          </button>
                        )}
                        {/* Tombol "Selesai" dihapus: syaratnya `paid && kitchenDone
                            && !closed`, padahal isOrderClosed() = CANCELLED ||
                            isOrderPaid(), sehingga `!closed` tidak pernah true saat
                            `paid` true -- tombol itu tidak pernah tampil. Order lunas
                            memang sudah otomatis pindah ke Riwayat lewat isOrderClosed,
                            dan mejanya dilepas oleh migration 202612080059. */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPrintPreBill(order);
                          }}
                          className="h-8 w-8 rounded-md border border-[#A7F3D0] bg-white text-[#047857] flex items-center justify-center hover:bg-[#047857] hover:text-white transition-colors cursor-pointer"
                          title="Cetak Struk"
                        >
                          <Printer className="w-3 h-3" style={{ color: '#047857' }} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 2. CENTER PANEL: Category Pills & Product Grid matching Emerald Green Mockup */}
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
            {/* Category Pills Slider matching Mockup */}
            <div className="flex items-center gap-2 overflow-x-auto pb-3 mb-3 border-b border-slate-100 scrollbar-none shrink-0">
              <button type="button" onClick={() => setIsQueueOpen(true)}
                className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-emerald-700 bg-white px-3.5 text-xs font-extrabold text-emerald-800 lg:hidden">
                <FileText className="h-3.5 w-3.5" /> Antrian ({activeHoldOrders.length})
              </button>
              {categories.map((cat) => {
                const isSelected = selectedCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    onClick={() => setSelectedCategory(cat.id)}
                    className="shrink-0 cursor-pointer whitespace-nowrap rounded-full px-5 py-2 text-xs font-extrabold tracking-wide transition-all active:scale-95"
                    style={
                      isSelected
                        ? { background: '#047857', color: '#ffffff', boxShadow: '0 2px 8px rgba(4,120,87,0.2)' }
                        : { background: '#F3F4F6', color: '#374151' }
                    }
                  >
                    {cat.label}
                  </button>
                );
              })}

            </div>

            {/* Product Catalog Grid (4 cols x 2 rows on desktop) — Ultra Compact Card Heights */}
            <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5 p-0.5 content-start auto-rows-max scrollbar-thin">
              {filteredMenu.length === 0 ? (
                <div className="col-span-full py-16 text-center text-slate-400 text-xs font-bold space-y-2">
                  <Utensils className="w-10 h-10 text-slate-300 mx-auto" />
                  <p>Menu tidak ditemukan</p>
                </div>
              ) : (
                filteredMenu.map((item) => {
                  const hasCondiments = isCondimentsEnabled && (condimentGroups || []).some(
                    (g) => isGroupApplicable(g, item)
                  );
                  const isItemInCart = cartItems.some((ci) => ci.menuId === item.id);

                  return (
                    <POSMenuItemCard
                      key={item.id}
                      item={item}
                      isSelectedInCart={isItemInCart}
                      onAddToCart={item.isManualPrice ? handleOpenManualItem : handleAddToCart}
                      onOpenCondiments={item.isManualPrice ? undefined : handleOpenCondimentModal}
                      hasCondiments={!item.isManualPrice && hasCondiments}
                      isPaidOrder={isPaidOrder}
                      onSoldOut={onOpenMenuAvailability}
                    />
                  );
                })
              )}
            </div>

          </div>
        </div>

        {/* 3. RIGHT PANEL: ORDER CART SIDEBAR (Ultra Compact & Minimalist Layout) */}
        <div className={`${isCartOpen ? 'fixed inset-0 z-40 flex' : 'hidden'} w-full shrink-0 flex-col overflow-hidden border border-slate-200 bg-white shadow-sm md:static md:z-auto md:flex md:h-full md:min-h-0 md:w-80 md:rounded-2xl lg:w-[340px] xl:w-96`}>
          <div className="flex h-full flex-col overflow-hidden">
            <button type="button" onClick={() => setIsCartOpen(false)}
              className="flex min-h-11 shrink-0 items-center gap-2 border-b border-slate-100 px-4 pt-[env(safe-area-inset-top)] text-[13px] font-extrabold text-emerald-800 md:hidden">
              <ChevronLeft className="h-4 w-4" /> Tambah menu lagi
            </button>

            {/* Cart Header Top Row with Live Customer Name & Pure Text Table Number Input */}
            <div className="shrink-0 p-3 border-b border-slate-100 space-y-2">
              {cartTakeAway.quantity > 0 && (
                <div className="flex items-center justify-center rounded-xl bg-amber-400 px-3 py-2 text-[13px] font-black uppercase leading-none tracking-wide text-slate-950" role="status">
                  {cartTakeAway.all ? 'Take away' : `Ada take away · ${cartTakeAway.quantity} porsi`}
                </div>
              )}
              {/* Top Row: identity only. Topping has one source of control in HeaderBar. */}
              <div className="flex items-center justify-between gap-2">
                <span className="px-2.5 py-1 rounded-xl font-extrabold text-xs font-mono shrink-0" style={{ background: '#DCFCE7', color: '#166534' }}>
                  {currentEditingOrder ? formatOrderLabel(currentEditingOrder, orders) : 'Baru'}
                </span>

                <span className={`rounded-lg border px-2 py-1 text-[9px] font-black uppercase ${isCondimentsEnabled ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
                  Topping {isCondimentsEnabled ? 'aktif' : 'nonaktif'}
                </span>
              </div>

              {currentEditingOrder && onAcceptOrder && needsStaffAcceptance(currentEditingOrder) && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-orange-200 bg-orange-50 py-1.5 pl-3 pr-1.5" role="status">
                  <span className="text-[11px] font-bold leading-snug text-orange-900">Pelanggan menunggu pesanan diterima</span>
                  <button type="button" disabled={acceptingOrderIds.includes(currentEditingOrder.id)} onClick={() => onAcceptOrder(currentEditingOrder)}
                    className="min-h-9 shrink-0 rounded-lg bg-emerald-600 px-3 text-[12px] font-extrabold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60">Terima</button>
                </div>
              )}

              {billNotice && (
                <div role="status" className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${billNotice.conflict ? 'border-rose-300 bg-rose-50 text-rose-900' : 'border-sky-200 bg-sky-50 text-sky-900'}`}>
                  <span className="text-[12px] font-bold leading-snug">{billNotice.text}</span>
                  <button type="button"
                    onClick={() => { if (billNotice.conflict && currentEditingOrder) handleLoadExistingOrder(currentEditingOrder, true); else setBillNotice(null); }}
                    className={`min-h-9 shrink-0 rounded-lg px-3 text-[12px] font-extrabold ${billNotice.conflict ? 'bg-rose-700 text-white' : 'bg-white text-sky-900'}`}>
                    {billNotice.conflict ? 'Muat ulang' : 'Oke'}
                  </button>
                </div>
              )}

              {isPaidOrder && (
                <div className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-[10px] font-black uppercase tracking-wide text-slate-600" role="status">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Lunas · Pesanan terkunci
                </div>
              )}

              {/* Compact Channel & Online Merchant Selector (accessible on mobile & desktop) */}
              <div className="grid grid-cols-5 gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  disabled={isPaidOrder}
                  onClick={() => handleSelectOrderTypeMode('DINE_IN')}
                  className="rounded-lg py-1 text-[10px] font-extrabold transition-all cursor-pointer disabled:cursor-not-allowed"
                  style={
                    orderType === 'DINE_IN' && !merchantChannel
                      ? { background: '#047857', color: '#ffffff' }
                      : { color: '#475569' }
                  }
                >
                  Dine In
                </button>
                <button
                  type="button"
                  disabled={isPaidOrder}
                  onClick={() => handleSelectOrderTypeMode('TAKE_AWAY')}
                  className="rounded-lg py-1 text-[10px] font-extrabold transition-all cursor-pointer disabled:cursor-not-allowed"
                  style={
                    orderType === 'TAKE_AWAY' && !merchantChannel
                      ? { background: '#047857', color: '#ffffff' }
                      : { color: '#475569' }
                  }
                >
                  Bungkus
                </button>
                {ONLINE_MERCHANT_CHANNELS.map((ch) => {
                  const meta = ONLINE_MERCHANT_META[ch];
                  const active = merchantChannel === ch;
                  return (
                    <button
                      key={ch}
                      type="button"
                      disabled={isPaidOrder}
                      onClick={() => handleSelectMerchantMode(active ? undefined : ch)}
                      className="rounded-lg py-1 text-[10px] font-extrabold transition-all cursor-pointer disabled:cursor-not-allowed"
                      style={
                        active
                          ? { background: meta.activeBg, color: '#ffffff' }
                          : { color: '#334155' }
                      }
                      title={`Order Online ${meta.fullLabel}`}
                    >
                      {meta.shortLabel}
                    </button>
                  );
                })}
              </div>

              {merchantChannel && (
                <div
                  className="flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[10px] font-extrabold"
                  style={{
                    background: ONLINE_MERCHANT_META[merchantChannel].badgeBg,
                    color: ONLINE_MERCHANT_META[merchantChannel].badgeText,
                    borderColor: ONLINE_MERCHANT_META[merchantChannel].badgeBorder,
                  }}
                >
                  <span className="flex items-center gap-1 truncate">
                    <Bike className="h-3.5 w-3.5 shrink-0" />
                    <span>Order {ONLINE_MERCHANT_META[merchantChannel].fullLabel} · Sinkron Stok & Jurnal</span>
                  </span>
                </div>
              )}

              {/* Bottom Row: Customer Name & Table Number / Merchant Order Code Inputs */}
              <div className="grid grid-cols-2 gap-2">
                <div className="flex items-center bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 transition-all focus-within:bg-white focus-within:border-[#047857] focus-within:ring-2 focus-within:ring-[#047857]/20">
                  <User className="w-3.5 h-3.5 text-slate-400 mr-1.5 shrink-0" />
                  <input
                    type="text"
                    disabled={isPaidOrder}
                    placeholder={merchantChannel ? 'Driver / Nama...' : 'Nama...'}
                    value={customerName}
                    onChange={(e) => handleCustomerNameChange(e.target.value)}
                    className="w-full text-xs font-extrabold text-[#111827] bg-transparent placeholder:text-slate-400 outline-none border-none ring-0 shadow-none focus:outline-none focus:border-none focus:ring-0 disabled:cursor-not-allowed disabled:text-slate-400"
                    style={{ outline: 'none', border: 'none', boxShadow: 'none' }}
                    title={merchantChannel ? 'Nama Driver / Pelanggan Merchant' : 'Nama Pelanggan'}
                  />
                </div>

                {merchantChannel ? (
                  <div className="flex items-center bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 transition-all focus-within:bg-white focus-within:border-[#047857] focus-within:ring-2 focus-within:ring-[#047857]/20">
                    <Hash className="w-3.5 h-3.5 text-[#047857] mr-1 shrink-0" />
                    <input
                      type="text"
                      disabled={isPaidOrder}
                      placeholder="Kode order..."
                      value={merchantOrderCode}
                      onChange={(e) => {
                        if (!isPaidOrder) setMerchantOrderCode(e.target.value);
                      }}
                      className="w-full text-xs font-extrabold text-[#111827] bg-transparent placeholder:text-slate-400 outline-none border-none ring-0 shadow-none focus:outline-none focus:border-none focus:ring-0 disabled:cursor-not-allowed disabled:text-slate-400"
                      style={{ outline: 'none', border: 'none', boxShadow: 'none' }}
                      title="Nomor / PIN order di aplikasi Grab, Shopee, atau Gojek (opsional)"
                    />
                  </div>
                ) : (
                  <div className="flex items-center bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 transition-all focus-within:bg-white focus-within:border-[#047857] focus-within:ring-2 focus-within:ring-[#047857]/20">
                    <span className="text-[11px] font-extrabold text-[#047857] mr-1.5 shrink-0 select-none">Meja</span>
                    <input
                      type="text"
                      disabled={isPaidOrder}
                      placeholder="-"
                      value={selectedTable === '-' ? '' : selectedTable}
                      onChange={(e) => handleSelectTable(e.target.value)}
                      className="w-full text-xs font-extrabold text-[#111827] bg-transparent placeholder:text-slate-400 outline-none border-none ring-0 shadow-none focus:outline-none focus:border-none focus:ring-0 disabled:cursor-not-allowed disabled:text-slate-400"
                      style={{ outline: 'none', border: 'none', boxShadow: 'none' }}
                      title="Ketik nomor meja (misal: 1, 2, 5, 12B)"
                    />
                  </div>
                )}
              </div>
              {tableWarning && (
                <p role="status" className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[12px] font-bold leading-snug text-amber-900">{tableWarning}</p>
              )}
            </div>

            {/* Cart Items List — Tight, Minimalist Row Height & Inline Price/Notes */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2 scrollbar-thin">
              {cartItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                  <div className="w-16 h-16 rounded-full bg-[#ECFDF5] flex items-center justify-center text-[#047857] shadow-inner">
                    <ShoppingBag className="w-8 h-8" />
                  </div>
                  <h4 className="text-xs font-extrabold text-[#111827]">Keranjang Kosong</h4>
                  <p className="text-[11px] font-bold text-slate-400">Pilih menu di sebelah kiri</p>
                </div>
              ) : (
                cartItems.map((item) => (
                  <div key={item.id} className="pb-1.5 border-b border-slate-100 last:border-0 space-y-1">
                    {/* Top Row: Item Name + Stepper Controls */}
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold text-[#111827] truncate leading-tight flex-1">
                        {item.menuName}
                      </p>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <div className="flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg p-0.5">
                          <button
                            type="button"
                            disabled={isPaidOrder}
                            onClick={() => handleUpdateQuantity(item.id, -1)}
                            aria-label={`Kurangi ${item.menuName}`}
                            className="h-8 w-8 rounded-md bg-white border border-slate-200 text-slate-600 flex items-center justify-center hover:bg-slate-100 cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-300"
                          >
                            <Minus className="w-2.5 h-2.5 stroke-[2.5]" />
                          </button>
                          <span className="text-xs font-extrabold min-w-[14px] text-center font-mono text-[#111827]">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            disabled={isPaidOrder}
                            onClick={() => handleUpdateQuantity(item.id, 1)}
                            aria-label={`Tambah ${item.menuName}`}
                            className="h-8 w-8 rounded-md text-white flex items-center justify-center cursor-pointer disabled:cursor-not-allowed disabled:opacity-35"
                            style={{ background: '#047857', color: '#ffffff' }}
                          >
                            <Plus className="w-2.5 h-2.5 stroke-[2.5] text-white" />
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={isPaidOrder}
                          onClick={() => handleUpdateQuantity(item.id, -item.quantity)}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer p-2 disabled:cursor-not-allowed disabled:text-slate-300"
                          title="Hapus item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Bottom Row: Price & Inline Note Input side-by-side */}
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-extrabold font-mono shrink-0" style={{ color: '#047857' }}>
                        Rp {(item.price * item.quantity).toLocaleString('id-ID')}
                      </p>
                      <input
                        type="text"
                        disabled={isPaidOrder}
                        placeholder="+ Catatan item..."
                        value={item.notes || ''}
                        onChange={(e) => handleUpdateNotes(item.id, e.target.value)}
                        className="flex-1 bg-slate-50/80 border border-slate-200 rounded-lg px-2 py-1.5 text-[12px] font-semibold text-[#111827] placeholder:text-slate-400 outline-none focus:bg-white focus:border-[#047857] transition-all disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                        title="Catatan pesanan"
                      />
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Cart Footer Breakdown — Minimalist Footer & No Duplicate Subtotal */}
            <div className="shrink-0 p-3 border-t border-slate-100 space-y-2 bg-white">
              {/* Discount and Tax inputs */}
              {(manualDiscountEnabled || taxEnabled) && (
              <div className={`grid gap-2 ${manualDiscountEnabled && taxEnabled ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {manualDiscountEnabled && (
                <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-bold text-slate-700">
                  {/* Pilih satuan diskon: % atau Rp */}
                  <button
                    type="button"
                    disabled={isPaidOrder}
                    onClick={() => {
                      setDiscountMode((m) => (m === 'PERCENT' ? 'AMOUNT' : 'PERCENT'));
                      setDiscountValue(0);
                      setDiscountType('NONE');
                    }}
                    className="shrink-0 rounded-lg bg-slate-100 px-1.5 py-0.5 text-[11px] font-black text-slate-600 hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                    title="Ganti satuan diskon (persen / rupiah)"
                  >
                    {discountMode === 'PERCENT' ? '%' : 'Rp'}
                  </button>
                  <input
                    type="number"
                    min="0"
                    max={discountMode === 'PERCENT' ? 100 : undefined}
                    disabled={isPaidOrder}
                    placeholder={discountMode === 'PERCENT' ? 'Diskon %' : 'Diskon Rp'}
                    value={discountValue || ''}
                    onChange={(e) => {
                      const raw = Math.max(0, Number(e.target.value));
                      setDiscountValue(discountMode === 'PERCENT' ? Math.min(100, raw) : raw);
                      setDiscountType((current) => raw > 0 ? (current === 'NONE' ? 'PROMO' : current) : 'NONE');
                    }}
                    className="w-full bg-transparent font-extrabold outline-none text-[#111827] text-xs disabled:cursor-not-allowed disabled:text-slate-400"
                    title="Diskon manual aktif dari Pengaturan Operasional"
                  />
                  {discountMode === 'PERCENT' && discountValue > 0 && (
                    <span className="shrink-0 text-[10px] font-bold text-slate-400">
                      {Math.round(discountAmount / 1000)}rb
                    </span>
                  )}
                </div>
                )}
                {taxEnabled && (
                <div className={`flex items-center justify-between rounded-xl border px-2.5 py-1.5 text-xs font-bold ${taxValue > 0 || taxEnabled ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-50 text-slate-500'}`}>
                  <span>Pajak</span>
                  <span className="font-extrabold text-[11px]">{taxValue > 0 ? `${taxValue}%` : '0%'}</span>
                </div>
                )}
              </div>
              )}

              {manualDiscountEnabled && discountAmount > 0 && (
                <label className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5">
                  <span className="shrink-0 text-[10px] font-black uppercase tracking-wide text-amber-700">Alasan</span>
                  <select
                    value={discountType === 'NONE' ? 'PROMO' : discountType}
                    disabled={isPaidOrder}
                    onChange={(event) => setDiscountType(event.target.value as DiscountType)}
                    className="min-w-0 flex-1 bg-transparent text-xs font-extrabold text-[#111827] outline-none disabled:cursor-not-allowed disabled:text-slate-400"
                    aria-label="Kategori diskon"
                  >
                    {SELECTABLE_DISCOUNT_TYPES.map((type) => (
                      <option key={type} value={type}>{DISCOUNT_TYPE_LABELS[type]}</option>
                    ))}
                  </select>
                </label>
              )}

              {manualDiscountEnabled && discountAmount > 0 && discountType === 'STAFF_EATING' && (
                /* Daftar staf muncul sebagai saran, bukan kurungan: karyawan
                   perbantuan yang tidak permanen tetap bisa diketik. Saran itu
                   yang menjaga ejaan konsisten -- mengetik 're' langsung
                   menawarkan 'Rere', sehingga satu orang tidak terpecah
                   menjadi beberapa baris di laporan konsumsi karyawan. */
                <label className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1.5">
                  <span className="shrink-0 text-[10px] font-black uppercase tracking-wide text-emerald-700">Nama Staf</span>
                  <input
                    list="staff-eating-names"
                    value={customerName === 'Guest' ? '' : customerName}
                    disabled={isPaidOrder}
                    onChange={(event) => setCustomerName(event.target.value.trim() || 'Guest')}
                    placeholder="pilih atau ketik nama"
                    className="min-w-0 flex-1 bg-transparent text-xs font-extrabold text-[#111827] outline-none placeholder:font-bold placeholder:text-emerald-600/50 disabled:cursor-not-allowed disabled:text-slate-400"
                    aria-label="Nama staf yang makan"
                  />
                  <datalist id="staff-eating-names">
                    {staffNames.map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>
              )}

              {merchantChannel && cartItems.length > 0 && (
                <label className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
                  <div className="min-w-0">
                    <span className="block text-[10px] font-black uppercase tracking-wide text-emerald-800">
                      Kotor {ONLINE_MERCHANT_META[merchantChannel].shortLabel} (Opsional)
                    </span>
                    <span className="block truncate text-[9px] font-semibold text-slate-500">
                      Kosong = harga menu · bisa dikoreksi di Jurnal
                    </span>
                  </div>
                  <div className="flex w-32 shrink-0 items-center rounded-lg border border-emerald-200 bg-white px-2 py-1">
                    <span className="mr-1 text-[10px] font-black text-slate-400">Rp</span>
                    <input
                      type="number"
                      min="0"
                      inputMode="numeric"
                      disabled={isPaidOrder}
                      placeholder={menuBaseTotal.toLocaleString('id-ID')}
                      value={merchantGrossInput}
                      onChange={(e) => setMerchantGrossInput(e.target.value)}
                      className="w-full bg-transparent text-right font-mono text-xs font-extrabold text-[#111827] outline-none placeholder:text-slate-300 disabled:cursor-not-allowed"
                      title="Isi bila nominal kotor di aplikasi merchant berbeda dari harga menu POS"
                    />
                  </div>
                </label>
              )}

              {/* Subtotal row ONLY rendered if discount, tax, or custom merchant gross > 0 */}
              {(discountAmount > 0 || taxAmount > 0 || (merchantChannel && parsedMerchantGross > 0 && parsedMerchantGross !== subtotal)) && (
                <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                  <span>{merchantChannel ? 'Harga Menu POS' : 'Subtotal'}</span>
                  <span className="font-mono text-[#111827] text-xs font-extrabold">
                    Rp {subtotal.toLocaleString('id-ID')}
                  </span>
                </div>
              )}

              {/* Highlighted Total Box */}
              <div className="flex items-center justify-between rounded-xl px-2.5 py-2" style={{ background: '#F0FDF4', borderColor: '#A7F3D0', borderWidth: '1px' }}>
                <span className="text-[11px] font-extrabold uppercase tracking-wide text-[#111827]">
                  {merchantChannel ? `Kotor ${ONLINE_MERCHANT_META[merchantChannel].shortLabel}` : 'Total'}
                </span>
                <span className="text-lg font-extrabold font-mono" style={{ color: '#047857' }}>
                  Rp {total.toLocaleString('id-ID')}
                </span>
              </div>

              {/* Bottom Action Buttons */}
              <div className="flex flex-wrap gap-2 pt-0.5 pb-[max(12px,env(safe-area-inset-bottom))]">
                {currentEditingOrder && currentEditingOrder.status !== 'CANCELLED' && onVoidOrder && ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role) && (
                  <button
                    type="button"
                    onClick={() => setIsVoidModalOpen(true)}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                    title={isLoadedClosed ? 'Void transaksi selesai/lunas' : 'Void pesanan dengan persetujuan'}
                    aria-label={isLoadedClosed ? 'Void transaksi selesai/lunas' : 'Void pesanan'}
                  >
                    <Ban className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={cartItems.length === 0}
                  onClick={() => onPrintPreBill(buildCurrentOrderDraft() as Order)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50"
                  title="Cetak Tagihan"
                  aria-label="Cetak tagihan"
                >
                  <Printer className="w-4 h-4" />
                </button>
                {onSplitOrder && currentEditingOrder && !isLoadedClosed && !isPaidOrder && !merchantChannel && cartQuantity > 1 && (
                  <button
                    type="button"
                    disabled={!isShiftActiveForCurrentContext || billNotice?.conflict}
                    onClick={() => {
                      if (hasUnsavedOrderChanges(buildCurrentOrderDraft(), baseOrderRef.current || currentEditingOrder)) {
                        setBillNotice({ conflict: false, text: 'Simpan ubahan pesanan dulu, lalu buka lagi untuk memisah tagihan.' });
                        return;
                      }
                      setSplitTarget(currentEditingOrder);
                    }}
                    className="flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    title="Pisah tagihan"
                    aria-label="Pisah tagihan"
                  >
                    <Scissors className="h-4 w-4" /> Pisah
                  </button>
                )}

                <button
                  type="button"
                  disabled={cartItems.length === 0 || !isShiftActiveForCurrentContext || isPaidOrder || billNotice?.conflict}
                  onClick={() => {
                    if (confirmBeforeSaveOrder && pendingConfirm !== 'SAVE') { setPendingConfirm('SAVE'); return; }
                    if (!acquireSubmitLock()) return;
                    setPendingConfirm(null);
                    const draft = buildCurrentOrderDraft() as Order;
                    // Tunggu hasil simpan: jangan kosongkan keranjang bila server
                    // menolak/masih offline, agar pesanan kasir tidak hilang.
                    void (async () => {
                      const saved = await onSaveHoldOrder(draft);
                      if (saved !== false) handleClearCart();
                    })();
                  }}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-3.5 py-3 text-xs font-extrabold text-[#111827] transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Save className="w-4 h-4" style={{ color: '#047857' }} />
                  <span>Simpan</span>
                </button>

                {isLoadedClosed ? (
                  /* Order sudah selesai/batal: hanya penanda, tidak ada aksi. */
                  <div className="col-span-full flex flex-1 items-center justify-center gap-2 rounded-2xl bg-slate-100 px-4 py-3 text-xs font-extrabold text-slate-500 select-none">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{loadedStatus === 'CANCELLED' ? 'Pesanan Dibatalkan' : 'Pesanan Selesai'}</span>
                  </div>
                ) : isLoadedPaidActive ? (
                  <div className="col-span-full flex flex-1 items-center justify-center gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-xs font-extrabold text-amber-800">
                    <Clock className="h-4 w-4" />
                    <span>Lunas</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={cartItems.length === 0 || !isShiftActiveForCurrentContext || billNotice?.conflict}
                    onClick={() => {
                      if (confirmBeforePayment && pendingConfirm !== 'PAY') { setPendingConfirm('PAY'); return; }
                      setPendingConfirm(null);
                      if (!acquireSubmitLock()) return;
                      onOpenCheckoutModal(buildCurrentOrderDraft());
                    }}
                    className="col-span-full flex flex-1 items-center justify-center gap-2 rounded-2xl px-4 py-3 text-xs font-extrabold text-white shadow-sm transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                    style={{
                      background: merchantChannel
                        ? ONLINE_MERCHANT_META[merchantChannel].activeBg
                        : 'linear-gradient(180deg, #059669 0%, #047857 100%)',
                      color: '#ffffff',
                    }}
                  >
                    {merchantChannel ? <Bike className="w-4 h-4 text-white" /> : <CreditCard className="w-4 h-4 text-white" />}
                    <span className="text-[#ffffff]">
                      {merchantChannel ? `Proses ${ONLINE_MERCHANT_META[merchantChannel].shortLabel}` : 'Bayar'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* HP: keranjang dibuka dari bilah bawah supaya menu mendapat seluruh layar. */}
      <button type="button" onClick={() => setIsCartOpen(true)}
        className="mx-3 mb-[max(12px,env(safe-area-inset-bottom))] flex min-h-13 shrink-0 items-center justify-between gap-3 rounded-2xl bg-emerald-700 px-4 text-white shadow-lg active:scale-[0.99] md:hidden">
        <span className="flex items-center gap-2 text-[13px] font-extrabold"><ShoppingBag className="h-4 w-4" /> {cartQuantity > 0 ? `${cartQuantity} item` : 'Keranjang kosong'}</span>
        <span className="font-mono text-[15px] font-extrabold">Rp {total.toLocaleString('id-ID')}</span>
      </button>

      {splitTarget && onSplitOrder && (
        <SplitBillModal
          order={splitTarget}
          onClose={() => setSplitTarget(null)}
          onConfirm={async (request) => {
            const created = await onSplitOrder(request);
            // Buka tagihan barunya supaya kasir bisa langsung menekan Bayar.
            if (created) handleLoadExistingOrder(created, true);
            return Boolean(created);
          }}
        />
      )}

      {leavePrompt && (
        <div role="dialog" aria-modal="true" aria-label="Pesanan belum disimpan" className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/40 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h3 className="text-base font-extrabold text-slate-900">Pesanan belum disimpan</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-slate-600">{currentEditingOrder ? 'Ubahan pada pesanan ini' : `${cartQuantity} item di keranjang`} akan hilang kalau dilanjutkan.</p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => { const { proceed } = leavePrompt; setLeavePrompt(null); proceed(); }}
                className="min-h-11 rounded-xl border border-rose-200 bg-rose-50 text-[13px] font-extrabold text-rose-700">Buang</button>
              <button type="button" autoFocus onClick={() => setLeavePrompt(null)}
                className="min-h-11 rounded-xl bg-emerald-700 text-[13px] font-extrabold text-white">Kembali</button>
            </div>
          </div>
        </div>
      )}

      {/* Condiment / Topping Selection Modal */}
      <CondimentSelectionModal
        isOpen={isCondimentModalOpen}
        onClose={() => {
          setIsCondimentModalOpen(false);
          setActiveItemForCondiment(null);
        }}
        menuItem={activeItemForCondiment}
        condimentGroups={condimentGroups || []}
        onConfirm={(menuItem, selectedCondiments, notes, extraPrice) => {
          if (isPaidOrder) {
            setIsCondimentModalOpen(false);
            setActiveItemForCondiment(null);
            return;
          }
          setCartItems((prev) => consolidateCartItems([
            ...prev,
            {
              id: 'cart-' + Date.now() + Math.random().toString(36).substring(2, 4),
              menuId: menuItem.id,
              menuName: menuItem.name,
              price: menuItem.price + extraPrice,
              quantity: 1,
              category: menuItem.category,
              notes: notes || undefined,
              selectedCondiments: selectedCondiments.length > 0 ? selectedCondiments : undefined
            }
          ]));
          setIsCondimentModalOpen(false);
          setActiveItemForCondiment(null);
        }}
      />

      {isVoidModalOpen && currentEditingOrder && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700"><Ban className="h-5 w-5" /></div>
              <div><h3 className="font-extrabold text-slate-900">Void {formatOrderLabel(currentEditingOrder, orders)}</h3><p className="mt-1 text-xs text-slate-500">{currentEditingOrder.paymentStatus === 'PAID' ? 'Pembayaran ditandai refund, stok dikembalikan, dan ' : 'Stok dikembalikan dan '}tindakan dicatat atas akun approver.</p></div>
            </div>
            <textarea autoFocus value={voidReason} onChange={(event) => setVoidReason(event.target.value)} className="ui-input mt-4 min-h-24 resize-none" placeholder="Alasan void wajib diisi…" />
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => { setIsVoidModalOpen(false); setVoidReason(''); }} className="ui-button ui-button-secondary px-4 py-2 text-xs">Batal</button>
              <button type="button" disabled={!voidReason.trim() || isVoiding} onClick={() => {
                if (isVoiding) return;
                setIsVoiding(true);
                void (async () => {
                  try {
                    if (await onVoidOrder(currentEditingOrder.id, voidReason.trim()) === false) return;
                    setIsVoidModalOpen(false);
                    setVoidReason('');
                    handleClearCart();
                  } finally { setIsVoiding(false); }
                })();
              }} className="ui-button ui-button-danger px-4 py-2 text-xs disabled:opacity-40">Konfirmasi Void</button>
            </div>
          </div>
        </div>
      )}

      {manualItemSource && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 backdrop-blur-sm bg-black/40">
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 text-white" style={{ background: '#047857' }}>
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-widest opacity-80">Item manual non-stok</p>
                <h3 className="text-base font-extrabold">Tambah Item Lainnya</h3>
              </div>
              <button type="button" onClick={() => setManualItemSource(null)}
                className="rounded-full p-2 transition-colors hover:bg-white/20">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <label className="ui-form-group">
                <span className="ui-form-label">Nama item / penjualan</span>
                <input autoFocus value={manualItemDraft.name}
                  onChange={(e) => setManualItemDraft({ ...manualItemDraft, name: e.target.value })}
                  placeholder="Contoh: Alpukat tambahan"
                  className="ui-input" />
              </label>
              <label className="ui-form-group">
                <span className="ui-form-label">Harga jual</span>
                <input type="number" min="1" inputMode="numeric" value={manualItemDraft.price}
                  onChange={(e) => setManualItemDraft({ ...manualItemDraft, price: e.target.value })}
                  placeholder="Rp 0"
                  className="ui-input" />
              </label>
              <label className="ui-form-group">
                <span className="ui-form-label">Keterangan <span className="normal-case font-normal text-slate-400">(opsional)</span></span>
                <textarea value={manualItemDraft.notes}
                  onChange={(e) => setManualItemDraft({ ...manualItemDraft, notes: e.target.value })}
                  placeholder="Catatan untuk struk / dapur"
                  className="ui-input resize-none"
                  style={{ minHeight: '80px', paddingTop: '10px', paddingBottom: '10px' }} />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 p-4 bg-slate-50">
              <button type="button" onClick={() => setManualItemSource(null)}
                className="ui-button ui-button-secondary">
                Batal
              </button>
              <button type="button"
                disabled={!manualItemDraft.name.trim() || Number(manualItemDraft.price) <= 0}
                onClick={handleConfirmManualItem}
                className="ui-button ui-button-primary">
                Tambah ke Order
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
