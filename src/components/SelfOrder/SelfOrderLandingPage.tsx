import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BellRing,
  Check,
  ChefHat,
  ChevronRight,
  Clock3,
  Download,
  ExternalLink,
  Home,
  Info,
  Instagram,
  LoaderCircle,
  MapPin,
  MessageCircle,
  Minus,
  Moon,
  Pencil,
  Plus,
  QrCode,
  Receipt,
  Search,
  Share2,
  ShieldCheck,
  Star,
  Sun,
  UserRound,
  Utensils,
  Wifi,
  X,
} from 'lucide-react';
import {isGroupApplicable} from '../../utils/condimentUtils';
import {optimizeCloudinaryImage} from '../../utils/imageUrl';
import {activeLandingPromos, landingLinks, landingThemeVars, LANDING_LINK_META, resolveHeroPhotos, resolveLandingCopy, safeExternalUrl} from '../../utils/landingCustomization';
import {
  Branch,
  CategoryType,
  CondimentGroup,
  MenuItem,
  Order,
  OrderItem,
  RestaurantProfile,
  RestaurantTable,
  SelectedCondimentGroup,
} from '../../types/pos';
import {getPublicOrder, getPublicOrderStatus} from '../../services/orderService';
import {sendTableServiceRequest, type ServiceRequestType} from '../../services/serviceRequestService';
import {CondimentSelectionModal, minimumChoices} from '../POS/CondimentSelectionModal';
import {clearDeviceSession, clearDraft, readDeviceSession, readDraft, resolveRestoreAction, writeDeviceSession, writeDraft, type SelfOrderDeviceSession} from '../../utils/selfOrderDevice';
import {pickLatestOrder, resolveSelfOrderStage, selfOrderPollDelay} from '../../utils/selfOrderProgress';
import {OrderProgressCard} from './OrderProgressCard';
import {LandingPromoCarousel} from './LandingPromoCarousel';
import {HeroSlideshow} from './HeroSlideshow';
import {bumpCard, flyToCart, reducedMotion, runStepTransition, supportsViewTransition} from './selfOrderMotion';
import {FiveStars, GoogleIcon, InstagramIcon, MapsIcon, TikTokIcon, WhatsAppIcon} from './BrandIcons';

type CustomerThemePreference = 'LIGHT' | 'DARK' | null;
const CUSTOMER_THEME_STORAGE_KEY = 'omnipos_so_customer_theme_v1';

const readStoredCustomerTheme = (): CustomerThemePreference => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CUSTOMER_THEME_STORAGE_KEY);
    return raw === 'LIGHT' || raw === 'DARK' ? raw : null;
  } catch {
    return null;
  }
};

const writeStoredCustomerTheme = (value: 'LIGHT' | 'DARK') => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOMER_THEME_STORAGE_KEY, value);
  } catch {
    // ignore private browsing quota errors
  }
};

export type SelfOrderStep = 'LANDING' | 'TABLE_INPUT' | 'MENU' | 'CART' | 'SENDING' | 'ORDER_SUCCESS';
const SELF_ORDER_STEP_ORDER: SelfOrderStep[] = ['LANDING', 'TABLE_INPUT', 'MENU', 'CART', 'SENDING', 'ORDER_SUCCESS'];

interface SelfOrderLandingPageProps {
  tables: RestaurantTable[];
  menuItems: MenuItem[];
  profile: RestaurantProfile;
  condimentGroups: CondimentGroup[];
  isSelfOrderSystemEnabled?: boolean;
  orders?: Order[];
  onSubmitCustomerOrder: (order: Order) => Promise<Order>;
  initialTableNumber?: string;
  currentBranch: Branch;
  onShowToast?: (title: string, message: string) => void;
  isShiftActive?: boolean;
  /** Baca status meja terbaru dari server; dipakai saat meja terlihat belum aktif. */
  onRefreshTables?: () => Promise<RestaurantTable[]>;
}

/** Nilai isian disimpan huruf kapital (MIE, SAWI) — tampilkan rapi ke pelanggan. */
const prettyOption = (name: string) => (name === name.toUpperCase()
  ? name.toLowerCase().replace(/(^|[\s/(+-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
  : name);

/** Server menjawab dan menolak (4xx). Selain itu nasib kiriman belum diketahui. */
const isServerRejection = (error: unknown) => {
  const status = Number((error as { status?: number } | null)?.status);
  return status >= 400 && status < 500;
};

const formatMoney = (value: number) => `Rp ${value.toLocaleString('id-ID')}`;

const categoryOptions: Array<{key: CategoryType; label: string; emoji: string}> = [
  {key: 'ALL', label: 'Semua', emoji: '🍽️'},
  {key: 'BAKSO', label: 'Bakso', emoji: '🥣'},
  {key: 'MIE AYAM', label: 'Mie Ayam', emoji: '🍜'},
  {key: 'MAKANAN', label: 'Makanan', emoji: '🍛'},
  {key: 'TAMBAHAN', label: 'Topping', emoji: '🧆'},
  {key: 'KRIUK', label: 'Kriuk', emoji: '🥟'},
  {key: 'MINUMAN', label: 'Minuman', emoji: '🥤'},
  {key: 'BUNDLING', label: 'Paket', emoji: '🎁'},
];
const categoryLabelFor = (key?: string) => categoryOptions.find((c) => c.key === key)?.label || 'Menu';

const normalizeWhatsappNumber = (value: string) => {
  const digits = value.replace(/[^0-9]/g, '');
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
};

const normalizeTableNum = (value: string) => {
  if (!value) return '';
  const normalized = value.trim().toUpperCase().replace(/^M-?/i, '').replace(/^0+/, '');
  return normalized || value.trim().toUpperCase();
};


/** Sidik isi kiriman: isi yang sama dikirim ulang sebagai pesanan yang sama. */
const submissionKey = (branchId: string, tableNumber: string, customerName: string, orderNotes: string, items: OrderItem[]) =>
  JSON.stringify([branchId, tableNumber, customerName.trim(), orderNotes.trim(), items]);

const normalizeCondimentLabel = (value: string) =>
  value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

const SELF_ORDER_STEP_LABELS = ['Data', 'Menu', 'Cek'] as const;

const SelfOrderStepProgress = ({step}: {step: 1 | 2 | 3}) => (
  <div className="so-step-progress" role="img" aria-label={`Langkah ${step} dari 3: ${SELF_ORDER_STEP_LABELS[step - 1]}`}>
    {SELF_ORDER_STEP_LABELS.map((label, index) => {
      const item = index + 1;
      return (
        <span key={label} className="so-step-progress-item" data-current={item === step ? 'true' : 'false'}>
          <span className="so-step-progress-track"><span data-active={item <= step ? 'true' : 'false'} /></span>
          <span className="so-step-progress-label">{label}</span>
        </span>
      );
    })}
  </div>
);

export const SelfOrderLandingPage: React.FC<SelfOrderLandingPageProps> = ({
  tables,
  menuItems,
  profile,
  condimentGroups,
  orders = [],
  onSubmitCustomerOrder,
  initialTableNumber = '',
  currentBranch,
  onShowToast,
  isShiftActive = true,
  onRefreshTables,
}) => {
  const [activeStep, setActiveStepRaw] = useState<SelfOrderStep>('LANDING');
  const activeStepRef = useRef<SelfOrderStep>('LANDING');
  activeStepRef.current = activeStep;
  // Semua perpindahan layar lewat sini: View Transitions (dorong ala iOS) bila ada.
  const setActiveStep = useCallback((next: SelfOrderStep) => {
    const from = activeStepRef.current;
    if (next === from) return;
    const dir = SELF_ORDER_STEP_ORDER.indexOf(next) >= SELF_ORDER_STEP_ORDER.indexOf(from) ? 'forward' : 'backward';
    runStepTransition(dir, () => {
      setActiveStepRaw(next);
      // Layar baru selalu mulai dari atas.
      const scroller = document.querySelector('[data-self-order-scroll]');
      if (scroller) scroller.scrollTop = 0;
      window.scrollTo(0, 0);
    });
  }, []);
  // Arah transisi antar-layar: maju geser dari kanan, mundur dari kiri.
  // Hanya transform+opacity (GPU), dan dimatikan oleh prefers-reduced-motion di base.css.
  const prevStepRef = useRef<SelfOrderStep>(activeStep);
  const stepDirRef = useRef<'forward' | 'backward'>('forward');
  if (prevStepRef.current !== activeStep) {
    stepDirRef.current = SELF_ORDER_STEP_ORDER.indexOf(activeStep) >= SELF_ORDER_STEP_ORDER.indexOf(prevStepRef.current) ? 'forward' : 'backward';
    prevStepRef.current = activeStep;
  }
  // Bila View Transitions dipakai, animasi CSS per layar tidak perlu (hindari animasi ganda).
  const stepMotion = supportsViewTransition() ? '' : stepDirRef.current === 'forward' ? 'so-step-forward' : 'so-step-backward';
  const [selectedTable, setSelectedTable] = useState(initialTableNumber);
  const [customerName, setCustomerName] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [tableErrorMsg, setTableErrorMsg] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<CategoryType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [cartItems, setCartItems] = useState<OrderItem[]>([]);
  const [activeItemForCondiment, setActiveItemForCondiment] = useState<MenuItem | null>(null);
  const [editingCartItemId, setEditingCartItemId] = useState<string | null>(null);
  const [submittedOrderId, setSubmittedOrderId] = useState<string | null>(null);
  const [submittedOrderSnapshot, setSubmittedOrderSnapshot] = useState<Order | null>(null);
  const [deviceSession, setDeviceSession] = useState<SelfOrderDeviceSession | null>(() => readDeviceSession(currentBranch.id));
  // true sejak render pertama agar halaman depan tidak sempat berkedip.
  const [isRestoring, setIsRestoring] = useState(() => Boolean(readDeviceSession(currentBranch.id) || readDraft(currentBranch.id)));
  const [isResuming, setIsResuming] = useState(false);
  const [isAddonMode, setIsAddonMode] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const pendingSubmissionRef = useRef<{ fingerprint: string; order: Order } | null>(null);
  const [localToast, setLocalToast] = useState<string | null>(null);
  const [expandedNoteIds, setExpandedNoteIds] = useState<Set<string>>(new Set());
  const [showGeneralNote, setShowGeneralNote] = useState(false);
  const [serviceSending, setServiceSending] = useState<ServiceRequestType | null>(null);
  const [serviceCooldown, setServiceCooldown] = useState(false);
  const serviceCooldownTimerRef = useRef<number | null>(null);
  const localToastTimerRef = useRef<number | null>(null);

  const toast = (title: string, message: string) => {
    if (onShowToast) {
      onShowToast(title, message);
      return;
    }
    if (localToastTimerRef.current) window.clearTimeout(localToastTimerRef.current);
    setLocalToast(message);
    localToastTimerRef.current = window.setTimeout(() => setLocalToast(null), 3200);
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlTable = params.get('table');
    if (urlTable) setSelectedTable(urlTable.trim().replace(/^0+(?=\d)/, ''));
  }, []);

  useEffect(() => () => {
    if (localToastTimerRef.current) window.clearTimeout(localToastTimerRef.current);
    if (serviceCooldownTimerRef.current) window.clearTimeout(serviceCooldownTimerRef.current);
  }, []);

  const availableTables = useMemo(() => tables
    .filter((table) => (
      (!table.branchId || table.branchId === currentBranch.id)
      && table.isSelfOrderEnabled !== false
      && table.status === 'READY'
    ))
    .sort((a, b) => a.number.localeCompare(b.number, 'id', {numeric: true})), [tables, currentBranch.id]);

  const selectedTableObj = availableTables.find(
    (table) => normalizeTableNum(table.number) === normalizeTableNum(selectedTable),
  );

  const selectedTableState = tables.find(
    (table) => (!table.branchId || table.branchId === currentBranch.id)
      && normalizeTableNum(table.number) === normalizeTableNum(selectedTable),
  );
  const tableInputStatus = !selectedTable.trim()
    ? { label: 'Belum diisi', className: 'bg-[var(--so-brand-soft)] text-[var(--so-brand)]' }
    : !selectedTableState
      ? { label: 'Tidak ditemukan', className: 'bg-rose-50 text-rose-700' }
      : selectedTableState.status === 'OCCUPIED' || Boolean(selectedTableState.activeOrderId)
        ? { label: 'Terpakai', className: 'bg-rose-50 text-rose-700' }
        : selectedTableState.status === 'READY' && selectedTableState.isSelfOrderEnabled
          ? { label: 'Siap', className: 'bg-emerald-50 text-emerald-700' }
          : { label: 'Belum aktif', className: 'bg-[var(--so-surface-muted)] text-[var(--so-text-muted)]' };
  const [isCheckingTable, setIsCheckingTable] = useState(false);
  // Meja yang belum aktif tetap boleh ditekan: tamu sering scan lebih dulu, baru
  // kasir mengaktifkan mejanya. Status terbaru dicek saat tombol ditekan.
  const canProceedToMenu = Boolean(
    customerName.trim() && isShiftActive && !isCheckingTable && (selectedTableObj || (selectedTableState && onRefreshTables)),
  );

  // Cabut izin tambah pesanan, tetapi tetap ingat pesanannya: tamu yang sudah
  // bayar masih menunggu makanan dan boleh memuat ulang halaman.
  const closeDeviceSession = (session: SelfOrderDeviceSession) => {
    const closed = { ...session, sessionToken: '' };
    writeDeviceSession(closed);
    setDeviceSession(closed);
    setIsAddonMode(false);
  };

  // Dihitung dari status meja terbaru, bukan dihapus permanen: daftar meja bisa
  // tertinggal beberapa detik setelah pesanan terkirim.
  const sessionTable = deviceSession && tables.find(
    (table) => (!table.branchId || table.branchId === currentBranch.id)
      && normalizeTableNum(table.number) === normalizeTableNum(deviceSession.tableNumber),
  );
  const canAppendFromDevice = Boolean(
    deviceSession?.sessionToken
    && (!sessionTable || (
      sessionTable.status === 'OCCUPIED'
      && sessionTable.isSelfOrderEnabled !== false
      && (!sessionTable.activeOrderId || sessionTable.activeOrderId === deviceSession.orderId)
    )),
  );

  const liveSubmittedOrder = pickLatestOrder(orders.find((order) => order.id === submittedOrderId), submittedOrderSnapshot);
  const submittedTotalRef = useRef<number | null>(null);
  submittedTotalRef.current = liveSubmittedOrder?.total ?? null;
  const orderStage = resolveSelfOrderStage(liveSubmittedOrder);
  const isSubmittedPaid = liveSubmittedOrder?.paymentStatus === 'PAID';

  // Lunas: izin tambah pesanan dicabut. Batal: pesanan tidak perlu diingat lagi.
  useEffect(() => {
    if (!liveSubmittedOrder || !deviceSession) return;
    if (liveSubmittedOrder.id !== deviceSession.orderId) return;
    if (liveSubmittedOrder.status === 'CANCELLED') {
      clearDeviceSession(currentBranch.id);
      setDeviceSession(null);
      setIsAddonMode(false);
    } else if (liveSubmittedOrder.paymentStatus === 'PAID' && deviceSession.sessionToken) {
      closeDeviceSession(deviceSession);
    }
  }, [liveSubmittedOrder?.id, liveSubmittedOrder?.paymentStatus, liveSubmittedOrder?.status, currentBranch.id, deviceSession]);

  useEffect(() => {
    if (activeStep !== 'ORDER_SUCCESS' || !submittedOrderId || !currentBranch.id) return;
    const startedAt = Date.now();
    if (selfOrderPollDelay(orderStage, isSubmittedPaid, 0) === null) return;
    let active = true;
    let timer = 0;
    let refreshing = false;

    const refreshSubmittedOrder = () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      void getPublicOrderStatus(currentBranch.id, submittedOrderId)
        .then((order) => {
          if (active && order) {
            // Kasir mengubah isi bill: item dan total di HP ikut diperbarui.
            if (submittedTotalRef.current !== null && submittedTotalRef.current !== order.total) {
              void getPublicOrder(currentBranch.id, submittedOrderId)
                .then((latest) => { if (active && latest) setSubmittedOrderSnapshot(latest); })
                .catch(() => undefined);
            }
            setSubmittedOrderSnapshot((current) => current ? {
              ...current,
              status: order.status,
              isAccepted: order.isAccepted,
              paymentStatus: order.paymentStatus,
              updatedAt: order.updatedAt,
            } : order);
          }
        })
        .catch(() => undefined)
        .finally(() => { refreshing = false; });
    };

    // Rapat selama menunggu kasir, lalu melonggar; tab yang kembali aktif
    // langsung menyegarkan status.
    const schedule = () => {
      const delay = selfOrderPollDelay(orderStage, isSubmittedPaid, Date.now() - startedAt);
      if (delay !== null) timer = window.setTimeout(() => { refreshSubmittedOrder(); schedule(); }, delay);
    };
    refreshSubmittedOrder();
    schedule();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshSubmittedOrder();
    };
    window.addEventListener('focus', refreshSubmittedOrder);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('focus', refreshSubmittedOrder);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [activeStep, submittedOrderId, currentBranch.id, orderStage, isSubmittedPaid]);

  const filteredMenu = useMemo(() => menuItems.filter((item) => {
    if (item.isManualPrice) return false;
    const matchesCategory = selectedCategory === 'ALL' || item.category === selectedCategory;
    const keyword = searchQuery.trim().toLowerCase();
    return matchesCategory && (!keyword
      || item.name.toLowerCase().includes(keyword)
      || item.category.toLowerCase().includes(keyword));
  }), [menuItems, searchQuery, selectedCategory]);
  const filteredAvailableCount = filteredMenu.filter((item) => item.isAvailable !== false).length;

  const totalCartQty = cartItems.reduce((total, item) => total + item.quantity, 0);
  const totalAmount = cartItems.reduce((total, item) => total + item.price * item.quantity, 0);
  const submittedItemCount = (liveSubmittedOrder?.items || cartItems).reduce((total, item) => total + item.quantity, 0);
  const canAddMoreToActiveBill = Boolean(
    isShiftActive
    && canAppendFromDevice
    && (!liveSubmittedOrder || (liveSubmittedOrder.paymentStatus === 'UNPAID' && liveSubmittedOrder.status !== 'CANCELLED')),
  );

  const handleStartAddonOrder = () => {
    if (!deviceSession) return;
    if (!isShiftActive) {
      toast('Shift Kasir Tutup', 'Outlet sedang tidak menerima tambahan pesanan. Silakan hubungi kasir.');
      return;
    }
    setSelectedTable(deviceSession.tableNumber);
    setCustomerName(deviceSession.customerName);
    setCartItems([]);
    setOrderNotes('');
    setSearchQuery('');
    setSelectedCategory('ALL');
    setIsAddonMode(true);
    setActiveStep('MENU');
  };

  // Panggil kasir/pelayan dari HP pemesan. Backend table_service_requests
  // (migrasi 066) sudah ada; cooldown 45 dtk per meja & jenis dijaga server.
  const handleServiceRequest = async (type: ServiceRequestType) => {
    if (serviceSending || serviceCooldown) return;
    const tableNumber = selectedTable.trim() || deviceSession?.tableNumber || '';
    if (!tableNumber) {
      toast('Meja Belum Terdeteksi', 'Pindai ulang QR meja atau hubungi kasir.');
      return;
    }
    setServiceSending(type);
    try {
      const result = await sendTableServiceRequest({
        branchId: currentBranch.id,
        tableNumber,
        requestType: type,
      });
      toast('Panggilan Terkirim', result.message || 'Pelayan segera datang.');
      setServiceCooldown(true);
      if (serviceCooldownTimerRef.current) window.clearTimeout(serviceCooldownTimerRef.current);
      serviceCooldownTimerRef.current = window.setTimeout(() => setServiceCooldown(false), 45_000);
    } catch (error) {
      toast('Panggilan Gagal', error instanceof Error ? error.message : 'Coba lagi sebentar.');
    } finally {
      setServiceSending(null);
    }
  };

  const openLoadedOrder = (session: SelfOrderDeviceSession, latest: Order) => {
    setSelectedTable(latest.tableNumber || session.tableNumber);
    setCustomerName(session.customerName);
    setSubmittedOrderId(latest.id);
    setSubmittedOrderSnapshot(latest);
    setIsAddonMode(false);
    setActiveStep('ORDER_SUCCESS');
  };

  const handleResumeActiveOrderStatus = async () => {
    if (!deviceSession || isResuming) return;
    setIsResuming(true);
    try {
      const latest = await getPublicOrder(currentBranch.id, deviceSession.orderId);
      if (latest) {
        openLoadedOrder(deviceSession, latest);
      } else {
        clearDeviceSession(currentBranch.id);
        setDeviceSession(null);
        toast('Pesanan Tidak Ditemukan', 'Silakan tanyakan ke kasir.');
      }
    } catch {
      toast('Status Belum Bisa Dimuat', 'Pesanan kamu tetap aman di kasir. Periksa internet lalu coba lagi.');
    } finally {
      setIsResuming(false);
    }
  };

  // Halaman dimuat ulang: kembalikan tamu ke keranjang yang belum terkirim atau
  // ke status pesanannya, bukan ke halaman depan.
  useEffect(() => {
    const branchId = currentBranch.id;
    const session = readDeviceSession(branchId);
    setDeviceSession(session);
    if (activeStepRef.current !== 'LANDING') return;

    const draft = readDraft(branchId);
    if (draft && (!draft.isAddon || session?.sessionToken)) {
      pendingSubmissionRef.current = draft.pending || null;
      setCartItems(draft.cartItems);
      setSelectedTable(draft.tableNumber);
      setCustomerName(draft.customerName);
      setOrderNotes(draft.orderNotes);
      setIsAddonMode(draft.isAddon);
      setIsRestoring(false);
      setActiveStep('CART');
      const unconfirmed = draft.pending?.fingerprint
        === submissionKey(branchId, draft.tableNumber, draft.customerName, draft.orderNotes, draft.cartItems);
      if (unconfirmed) toast('Pesanan Belum Pasti Terkirim', 'Tekan kirim sekali lagi. Pesanan yang sama tidak akan dobel.');
      return;
    }
    if (!session) {
      setIsRestoring(false);
      return;
    }

    let active = true;
    setIsRestoring(true);
    // Internet lambat tidak boleh menahan tamu di layar tunggu; tombol "Lihat
    // status" tetap tersedia di halaman depan.
    const giveUp = window.setTimeout(() => setIsRestoring(false), 8_000);
    void (async () => {
      for (const wait of [0, 1_000, 2_500]) {
        if (wait) await new Promise((resolve) => window.setTimeout(resolve, wait));
        if (!active) return;
        try {
          const latest = await getPublicOrder(branchId, session.orderId);
          if (!active) return;
          const action = resolveRestoreAction(latest);
          if (action === 'FORGET') {
            clearDeviceSession(branchId);
            setDeviceSession(null);
          } else if (latest?.paymentStatus === 'PAID') {
            closeDeviceSession(session);
          }
          if (latest && action === 'OPEN' && activeStepRef.current === 'LANDING') openLoadedOrder(session, latest);
          break;
        } catch { /* coba lagi */ }
      }
      if (active) setIsRestoring(false);
    })();
    return () => {
      active = false;
      window.clearTimeout(giveUp);
    };
  }, [currentBranch.id]);

  // Keranjang yang belum terkirim ikut bertahan saat halaman dimuat ulang.
  useEffect(() => {
    if (isRestoring) return;
    if (cartItems.length === 0) {
      clearDraft(currentBranch.id);
      return;
    }
    writeDraft(currentBranch.id, {
      cartItems, tableNumber: selectedTable, customerName, orderNotes, isAddon: isAddonMode,
      pending: pendingSubmissionRef.current || undefined, savedAt: Date.now(),
    });
  }, [cartItems, selectedTable, customerName, orderNotes, isAddonMode, currentBranch.id, isRestoring]);

  const getItemCartQty = (menuId: string) => cartItems
    .filter((item) => item.menuId === menuId)
    .reduce((total, item) => total + item.quantity, 0);

  const serviceOpen = isShiftActive;
  const landingPromoList = useMemo(() => activeLandingPromos(profile), [profile]);
  const landingCopy = useMemo(() => resolveLandingCopy(profile), [profile]);
  const brandLinks = useMemo(() => landingLinks(profile), [profile]);
  // Hero: foto bergilir dari Pengaturan (foto custom / menu terpilih), tanpa harga.
  const heroPhotos = useMemo(() => resolveHeroPhotos(profile, menuItems), [profile, menuItems]);
  const heroTitle = useMemo(() => {
    const raw = String(profile.landingHeadline || 'Bakso hangat, langsung dari meja kamu').trim();
    const words = raw.split(/\s+/);
    if (words.length < 3) return { lead: '', accent: raw };
    const cut = Math.max(1, words.length - 2);
    return { lead: words.slice(0, cut).join(' '), accent: words.slice(cut).join(' ') };
  }, [profile.landingHeadline]);
  const availableMenuCount = useMemo(() => menuItems.filter((item) => item.isAvailable !== false).length, [menuItems]);
  const [prefersDark, setPrefersDark] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const [customerTheme, setCustomerTheme] = useState<CustomerThemePreference>(() => readStoredCustomerTheme());
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return undefined;
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const defaultDarkTheme = profile.landingTheme === 'DARK' || (profile.landingTheme === 'AUTO' && prefersDark);
  const isDarkTheme = customerTheme ? customerTheme === 'DARK' : defaultDarkTheme;
  const handleToggleCustomerTheme = () => {
    const next: 'LIGHT' | 'DARK' = isDarkTheme ? 'LIGHT' : 'DARK';
    setCustomerTheme(next);
    writeStoredCustomerTheme(next);
  };
  const renderThemeToggle = (variant: 'hero' | 'header') => (
    variant === 'hero' ? (
      <button
        type="button"
        onClick={handleToggleCustomerTheme}
        aria-label={isDarkTheme ? 'Ganti ke tampilan terang' : 'Ganti ke tampilan gelap'}
        title={isDarkTheme ? 'Ganti ke mode terang' : 'Ganti ke mode gelap'}
        className="so5-theme-pill"
      >
        {isDarkTheme
          ? <><Sun className="h-3.5 w-3.5 text-amber-300" /><span>Terang</span></>
          : <><Moon className="h-3.5 w-3.5" /><span>Gelap</span></>}
      </button>
    ) : (
      <button
        type="button"
        onClick={handleToggleCustomerTheme}
        aria-label={isDarkTheme ? 'Ganti ke tampilan terang' : 'Ganti ke tampilan gelap'}
        title={isDarkTheme ? 'Ganti ke mode terang' : 'Ganti ke mode gelap'}
        className="so-theme-btn"
      >
        {isDarkTheme ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </button>
    )
  );
  const themeStyle = useMemo(() => landingThemeVars(profile, isDarkTheme), [profile, isDarkTheme]);
  const supportPhone = normalizeWhatsappNumber(currentBranch.phone || profile.phone || '');
  const googleReviewUrl = profile.googleReviewUrl?.trim() || '';

  const handleStartOrder = () => {
    if (!isShiftActive) {
      toast('Shift Kasir Tutup', 'Outlet belum menerima Self-order. Silakan hubungi kasir.');
      return;
    }
    setActiveStep('TABLE_INPUT');
  };

  const handleProceedToMenu = async () => {
    setTableErrorMsg('');
    if (!isShiftActive) {
      setTableErrorMsg('Shift kasir outlet ini sedang tutup. Silakan hubungi kasir.');
      return;
    }
    if (!customerName.trim()) {
      setTableErrorMsg('Masukkan nama pemesan agar kasir mudah mengenali pesanan Anda.');
      return;
    }
    if (!selectedTable.trim()) {
      setTableErrorMsg('Masukkan nomor meja yang diberikan oleh kasir.');
      return;
    }

    const findTable = (list: RestaurantTable[]) => list.find(
      (table) => normalizeTableNum(table.number) === normalizeTableNum(selectedTable)
        && (!table.branchId || table.branchId === currentBranch.id),
    );
    let tableObj = findTable(tables);
    if (onRefreshTables && tableObj?.status !== 'READY') {
      setIsCheckingTable(true);
      try {
        tableObj = findTable(await onRefreshTables());
      } catch {
        setTableErrorMsg('Status meja belum bisa diperiksa. Periksa internet lalu coba lagi.');
        return;
      } finally {
        setIsCheckingTable(false);
      }
    }

    if (!tableObj) {
      setTableErrorMsg(`Meja ${selectedTable} tidak tersedia atau belum diaktifkan oleh kasir.`);
      return;
    }
    if (tableObj.status !== 'READY') {
      setTableErrorMsg(tableObj.status === 'OCCUPIED'
        ? `Meja ${selectedTable} sedang memiliki pesanan aktif. Tambah pesanan hanya dapat dilakukan dari HP pemesan awal; gunakan tombol Panggil Kasir di layar pesanan atau hubungi kasir.`
        : `Meja ${selectedTable} belum aktif. Minta kasir mengaktifkannya, lalu tekan tombol ini lagi.`);
      return;
    }
    if (!tableObj.isSelfOrderEnabled) {
      setTableErrorMsg(`Meja ${selectedTable} belum diaktifkan untuk self-order. Silakan hubungi kasir.`);
      return;
    }

    setActiveStep('MENU');
  };

  // Tombol kirim: panah melesat dulu (±0,4 dtk), baru pesanan dikirim.
  const [isLaunching, setIsLaunching] = useState(false);
  const handleLaunchSubmit = () => {
    if (isLaunching || isSubmitting) return;
    if (reducedMotion()) { void handleSubmitOrder(); return; }
    setIsLaunching(true);
    window.setTimeout(() => {
      setIsLaunching(false);
      void handleSubmitOrder();
    }, 420);
  };

  // Kartu terakhir yang diketuk: titik awal efek "terbang ke keranjang".
  const flySourceRef = useRef<{ rect: DOMRect | null; image?: string; el?: HTMLElement | null }>({ rect: null });
  const launchFly = () => {
    const { rect, image, el } = flySourceRef.current;
    flySourceRef.current = { rect: null };
    bumpCard(el ?? null);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => flyToCart(rect, image ? optimizeCloudinaryImage(image, 160) : undefined)));
  };

  const handleItemClick = (item: MenuItem, sourceEl?: HTMLElement | null) => {
    flySourceRef.current = { rect: sourceEl?.getBoundingClientRect() ?? null, image: item.image, el: sourceEl };
    if (!item.isAvailable) {
      toast('Menu Sedang Habis', `${item.name} belum tersedia. Silakan pilih menu lain.`);
      return;
    }

    if (condimentGroups.some((group) => isGroupApplicable(group, item))) {
      setActiveItemForCondiment(item);
      return;
    }

    setCartItems((current) => {
      const existingIndex = current.findIndex(
        (cartItem) => cartItem.menuId === item.id && !cartItem.selectedCondiments?.length && !cartItem.notes,
      );
      if (existingIndex >= 0) {
        return current.map((cartItem, index) => index === existingIndex
          ? {...cartItem, quantity: cartItem.quantity + 1}
          : cartItem);
      }
      return [...current, {
        id: `cust-${crypto.randomUUID()}`,
        menuId: item.id,
        menuName: item.name,
        price: item.price,
        quantity: 1,
        category: item.category,
      }];
    });
    launchFly();
  };

  const handleConfirmCondiments = (
    item: MenuItem,
    selectedCondiments: SelectedCondimentGroup[],
    notes: string,
    extraPrice: number,
    quantity = 1,
  ) => {
    if (editingCartItemId) {
      setCartItems((current) => current.map((cartItem) => cartItem.id === editingCartItemId ? {
        ...cartItem,
        price: item.price + extraPrice,
        notes: notes || undefined,
        selectedCondiments: selectedCondiments.length ? selectedCondiments : undefined,
      } : cartItem));
      setEditingCartItemId(null);
      return;
    }

    setCartItems((current) => [...current, {
      id: `cust-${crypto.randomUUID()}`,
      menuId: item.id,
      menuName: item.name,
      price: item.price + extraPrice,
      quantity: Math.max(1, Math.min(20, quantity)),
      category: item.category,
      notes: notes || undefined,
      selectedCondiments: selectedCondiments.length ? selectedCondiments : undefined,
    }]);
    launchFly();
  };

  const splitCartItemIntoSinglePortions = (cartItemId: string) => {
    setCartItems((current) => current.flatMap((item) => {
      if (item.id !== cartItemId || item.quantity <= 1) return [item];
      return Array.from({length: item.quantity}, (_, index) => ({
        ...item,
        id: `${item.id}-p${index + 1}-${Date.now()}`,
        quantity: 1,
      }));
    }));
    toast('Porsi Dipisahkan', 'Setiap porsi sekarang dapat memiliki catatan yang berbeda.');
  };

  const handleConfigureItem = (cartItem: OrderItem) => {
    if (cartItem.quantity > 1) {
      splitCartItemIntoSinglePortions(cartItem.id);
      return;
    }
    const menuItem = menuItems.find((item) => item.id === cartItem.menuId);
    if (!menuItem) return;
    setEditingCartItemId(cartItem.id);
    setActiveItemForCondiment(menuItem);
  };

  const handleUpdateQty = (cartItemId: string, delta: number) => {
    setCartItems((current) => current
      .map((item) => item.id === cartItemId
        ? (item.quantity + delta > 0 ? {...item, quantity: item.quantity + delta} : null)
        : item)
      .filter(Boolean) as OrderItem[]);
  };

  const handleUpdateItemNote = (cartItemId: string, value: string) => {
    setCartItems((current) => current.map((item) => item.id === cartItemId
      ? {...item, notes: value.slice(0, 240) || undefined}
      : item));
  };

  const toggleItemNote = (cartItemId: string) => {
    setExpandedNoteIds((current) => {
      const next = new Set(current);
      if (next.has(cartItemId)) next.delete(cartItemId);
      else next.add(cartItemId);
      return next;
    });
  };

  const rememberSubmittedOrder = (savedOrder: Order) => {
    pendingSubmissionRef.current = null;
    clearDraft(currentBranch.id);
    if (!savedOrder.selfOrderSessionToken && savedOrder.id === deviceSession?.orderId) return;
    const nextSession: SelfOrderDeviceSession = {
      branchId: currentBranch.id,
      orderId: savedOrder.id,
      orderNumber: savedOrder.orderNumber,
      tableNumber: savedOrder.tableNumber || selectedTable,
      customerName: savedOrder.customerName || customerName.trim(),
      sessionToken: savedOrder.selfOrderSessionToken || '',
      savedAt: Date.now(),
    };
    writeDeviceSession(nextSession);
    setDeviceSession(nextSession);
  };

  const handleSubmitOrder = async () => {
    if (isSubmitting) return;
    if (!isShiftActive) {
      toast('Pesanan Belum Dapat Dikirim', 'Shift kasir sedang tutup. Silakan hubungi kasir.');
      return;
    }
    // Kirim ulang isi yang sama setelah sinyal putus: pakai kiriman yang sama
    // persis, agar server mengenalinya dan tidak membuat pesanan kedua. Pesanan
    // pertama mungkin sudah masuk, jadi meja terisi dan stok habis tidak menahannya.
    const submissionFingerprint = submissionKey(currentBranch.id, selectedTable, customerName, orderNotes, cartItems);
    const retryOrder = pendingSubmissionRef.current?.fingerprint === submissionFingerprint
      ? pendingSubmissionRef.current.order
      : null;
    if (!customerName.trim() || (!selectedTableObj && !isAddonMode && !retryOrder) || cartItems.length === 0) {
      toast('Periksa Pesanan', 'Nama, nomor meja, dan isi keranjang wajib tersedia sebelum pesanan dikirim.');
      return;
    }

    const unavailableCartItem = !retryOrder && cartItems.find((cartItem) => (
      menuItems.find((menu) => menu.id === cartItem.menuId)?.isAvailable === false
    ));
    if (unavailableCartItem) {
      toast('Menu Baru Saja Habis', `${unavailableCartItem.menuName} tidak lagi tersedia. Hapus item tersebut atau pilih menu lain.`);
      setActiveStep('MENU');
      return;
    }

    // Guard kedua di level checkout. Walaupun item pernah masuk dari state lama,
    // KUAH / ISIAN yang berlaku untuk menu tidak boleh kosong.
    for (const cartItem of cartItems) {
      const menu = menuItems.find((item) => item.id === cartItem.menuId);
      if (!menu) continue;

      const applicableGroups = condimentGroups.filter((group) =>
        group.isActive !== false && isGroupApplicable(group, menu),
      );

      const selectedGroups = cartItem.selectedCondiments || [];
      const soldOutOption = applicableGroups
        .flatMap((group) => {
          const chosen = selectedGroups.find((selection) => normalizeCondimentLabel(selection.groupName) === normalizeCondimentLabel(group.name))?.options || [];
          return group.options.filter((option) => option.isAvailable === false && chosen.includes(option.name));
        })[0];
      if (soldOutOption) {
        toast('Pilihan Baru Saja Habis', `${soldOutOption.name} untuk ${cartItem.menuName} sudah habis. Pilih yang lain lalu simpan.`);
        setEditingCartItemId(cartItem.id);
        setActiveItemForCondiment(menu);
        return;
      }
      const missingGroup = applicableGroups.find((group) => {
        const normalizedGroup = normalizeCondimentLabel(group.name);
        const minimum = minimumChoices(group, true);
        if (!minimum) return false;

        const selected = selectedGroups.find(
          (selection) => normalizeCondimentLabel(selection.groupName) === normalizedGroup,
        );
        const selectedCount = selected?.options?.filter(Boolean).length || 0;
        return selectedCount < minimum;
      });

      if (missingGroup) {
        toast('Condiment Belum Lengkap', `${cartItem.menuName}: ${missingGroup.name} wajib dipilih.`);
        setEditingCartItemId(cartItem.id);
        setActiveItemForCondiment(menu);
        return;
      }
    }

    const findSelectedTable = (list: RestaurantTable[]) => list.find(
      (table) => (!table.branchId || table.branchId === currentBranch.id)
        && normalizeTableNum(table.number) === normalizeTableNum(selectedTable),
    );
    let freshTable = findSelectedTable(tables);

    // Kiriman sebelumnya tidak terjawab dan keranjangnya sudah diubah. Bila mejanya
    // kini terisi, pesanan pertama itu mungkin sudah masuk: kirim ulang yang sama
    // (tidak akan dobel) untuk menemukannya, bukan menolak tamu dari mejanya sendiri.
    const unanswered = !retryOrder && !isAddonMode ? pendingSubmissionRef.current?.order : undefined;
    if (unanswered && onRefreshTables) {
      setIsSubmitting(true);
      try {
        freshTable = findSelectedTable(await onRefreshTables());
        if (freshTable?.status === 'OCCUPIED') {
          const landed = await onSubmitCustomerOrder(unanswered);
          rememberSubmittedOrder(landed);
          setCartItems([]);
          setOrderNotes('');
          setSubmittedOrderId(landed.id);
          setSubmittedOrderSnapshot(landed);
          setActiveStep('ORDER_SUCCESS');
          toast('Pesanan Pertama Sudah Masuk', 'Yang tampil adalah pesanan yang diterima kasir. Pakai "Tambah pesanan" bila ada yang kurang.');
          return;
        }
        pendingSubmissionRef.current = null;
      } catch (error) {
        if (!isServerRejection(error)) {
          toast('Internet Belum Stabil', 'Pesanan belum bisa dipastikan. Coba kirim lagi sebentar.');
          return;
        }
        pendingSubmissionRef.current = null;
      } finally {
        setIsSubmitting(false);
      }
    }

    if (!freshTable) {
      toast('Meja Tidak Ditemukan', `Meja ${selectedTable} tidak tersedia. Silakan hubungi kasir.`);
      return;
    }
    if (!freshTable.isSelfOrderEnabled) {
      toast('Meja Belum Diaktifkan', `Meja ${selectedTable} belum diaktifkan untuk self-order.`);
      return;
    }
    const validAddonTarget = Boolean(
      isAddonMode
      && deviceSession?.sessionToken
      && freshTable.status === 'OCCUPIED'
      && (!freshTable.activeOrderId || freshTable.activeOrderId === deviceSession.orderId),
    );
    if (!retryOrder && !validAddonTarget && freshTable.status !== 'READY') {
      toast('Meja Sudah Terpakai', `Meja ${selectedTable} baru saja digunakan. Tambah pesanan hanya dari HP pemesan awal; tombol Panggil Kasir tersedia di layar status pesanan.`);
      return;
    }

    const draftOrder: Order = retryOrder || {
      id: crypto.randomUUID(),
      clientRequestId: crypto.randomUUID(),
      orderNumber: `#${Math.floor(100 + Math.random() * 900)}`,
      customerName: customerName.trim(),
      notes: orderNotes.trim() || undefined,
      tableNumber: selectedTable,
      type: 'DINE_IN',
      items: cartItems,
      subtotal: totalAmount,
      tax: 0,
      discount: 0,
      total: totalAmount,
      paymentMethod: 'CASH',
      paymentStatus: 'UNPAID',
      status: 'NEW',
      createdAt: new Date().toISOString(),
      shiftId: 'shift-self',
      branchId: currentBranch.id,
      cashierName: `Self Order - ${currentBranch.code || currentBranch.name}`,
      source: 'SELF_ORDER',
      parentOrderId: validAddonTarget ? deviceSession?.orderId : undefined,
      ...(validAddonTarget && deviceSession
        ? {
            appendToOrderId: deviceSession.orderId,
            tableSessionToken: deviceSession.sessionToken,
          }
        : {}),
    };

    pendingSubmissionRef.current = { fingerprint: submissionFingerprint, order: draftOrder };
    writeDraft(currentBranch.id, {
      cartItems, tableNumber: selectedTable, customerName, orderNotes, isAddon: isAddonMode,
      pending: pendingSubmissionRef.current, savedAt: Date.now(),
    });
    setIsSubmitting(true);
    setActiveStep('SENDING');
    const sendingStartedAt = Date.now();

    try {
      const savedOrder = await onSubmitCustomerOrder(draftOrder);
      // Ingat pesanan SEBELUM jeda animasi, supaya muat ulang di detik ini pun aman.
      rememberSubmittedOrder(savedOrder);
      // Pesanan sudah tersimpan; layar "mengirim" ditahan sebentar agar animasinya terbaca.
      const minSendingMs = reducedMotion() ? 0 : 1500;
      const remaining = minSendingMs - (Date.now() - sendingStartedAt);
      if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining));
      setIsAddonMode(false);
      setCartItems([]);
      setOrderNotes('');
      setSubmittedOrderId(savedOrder.id);
      setSubmittedOrderSnapshot(savedOrder);
      setActiveStep('ORDER_SUCCESS');
    } catch (error) {
      console.error('[SelfOrder] Submit Error:', {
        error: error instanceof Error ? error.message : String(error),
        table: selectedTable,
        branch: currentBranch.id,
        items: cartItems.length,
        total: totalAmount,
      });

      const errorMsg = error instanceof Error ? error.message : 'Silakan coba kirim ulang.';
      // Ditolak server berarti pasti tidak masuk; kiriman berikutnya benar-benar baru.
      if (isServerRejection(error)) pendingSubmissionRef.current = null;
      setActiveStep('CART');
      toast('Pesanan Belum Terkirim', errorMsg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetToLanding = () => {
    setIsAddonMode(false);
    setSubmittedOrderId(null);
    setSubmittedOrderSnapshot(null);
    setCartItems([]);
    setOrderNotes('');
    if (!deviceSession) {
      setCustomerName('');
    }
    setSearchQuery('');
    setSelectedCategory('ALL');
    setActiveStep('LANDING');
  };

  const handleShare = async () => {
    const order = liveSubmittedOrder;
    const text = order
      ? `${profile.name} · ${order.orderNumber} · Meja ${selectedTable} · ${formatMoney(order.total)}`
      : `${profile.name} · ${currentBranch.name}`;

    if (navigator.share) {
      await navigator.share({title: order ? 'Ringkasan pesanan' : profile.name, text, url: order ? undefined : window.location.href}).catch(() => undefined);
      return;
    }

    await navigator.clipboard.writeText(order ? text : window.location.href);
    toast('Berhasil Disalin', order ? 'Ringkasan pesanan disalin.' : 'Link outlet disalin.');
  };

  const handleSaveReceiptPng = () => {
    const order = liveSubmittedOrder;
    if (!order) {
      toast('Struk Belum Tersedia', 'Tunggu sampai data pesanan selesai dimuat.');
      return;
    }

    const items = order.items || [];
    const canvasWidth = 900;
    const itemHeight = (item: OrderItem) => 96
      + (item.selectedCondiments?.length || 0) * 32
      + (item.notes ? 42 : 0);
    const canvasHeight = 560 + items.reduce((sum, item) => sum + itemHeight(item), 0) + (order.notes ? 70 : 0);
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      toast('Gagal Membuat Struk', 'Browser tidak mendukung pembuatan gambar struk.');
      return;
    }

    const left = 70;
    const right = canvasWidth - 70;
    const drawLine = (y: number, color = '#fed7aa') => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    };

    ctx.fillStyle = '#fffaf5';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 0, canvasWidth, 180);

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 44px Arial, sans-serif';
    ctx.fillText(profile.name || 'BAKSO UJO', left, 78);
    ctx.font = '600 22px Arial, sans-serif';
    ctx.fillText(currentBranch.name, left, 116);
    ctx.font = '500 18px Arial, sans-serif';
    ctx.fillText('SELF ORDER · DINE IN', left, 150);

    let y = 235;
    ctx.fillStyle = '#1f2937';
    ctx.font = '800 27px Arial, sans-serif';
    ctx.fillText(`Order ${order.orderNumber}`, left, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f97316';
    ctx.fillText(`Meja ${selectedTable}`, right, y);
    ctx.textAlign = 'left';

    y += 42;
    ctx.fillStyle = '#64748b';
    ctx.font = '500 18px Arial, sans-serif';
    ctx.fillText(`Nama: ${order.customerName || customerName}`, left, y);
    ctx.textAlign = 'right';
    ctx.fillText(new Date(order.createdAt).toLocaleString('id-ID'), right, y);
    ctx.textAlign = 'left';

    y += 38;
    drawLine(y);
    y += 42;

    items.forEach((item, index) => {
      ctx.fillStyle = '#111827';
      ctx.font = '800 22px Arial, sans-serif';
      ctx.fillText(`${index + 1}. ${item.quantity}× ${item.menuName}`, left, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#ea580c';
      ctx.fillText(formatMoney(item.price * item.quantity), right, y);
      ctx.textAlign = 'left';
      y += 32;

      ctx.font = '500 17px Arial, sans-serif';
      ctx.fillStyle = '#64748b';
      item.selectedCondiments?.forEach((group) => {
        ctx.fillText(`${group.groupName}: ${group.options.join(', ')}`, left + 24, y);
        y += 28;
      });
      if (item.notes) {
        ctx.fillStyle = '#c2410c';
        ctx.fillText(`Catatan: ${item.notes}`, left + 24, y);
        y += 34;
      }
      y += 28;
      drawLine(y, '#ffedd5');
      y += 34;
    });

    if (order.notes) {
      ctx.fillStyle = '#7c2d12';
      ctx.font = '600 18px Arial, sans-serif';
      ctx.fillText(`Catatan umum: ${order.notes}`, left, y);
      y += 48;
    }

    ctx.fillStyle = '#64748b';
    ctx.font = '700 18px Arial, sans-serif';
    ctx.fillText('TOTAL', left, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f97316';
    ctx.font = '800 34px Arial, sans-serif';
    ctx.fillText(formatMoney(order.total), right, y + 5);
    ctx.textAlign = 'left';
    y += 72;
    drawLine(y);
    y += 50;

    ctx.fillStyle = '#111827';
    ctx.font = '800 20px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Terima kasih sudah pesan di Bakso Ujo', canvasWidth / 2, y);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 16px Arial, sans-serif';
    ctx.fillText('Simpan struk ini sebagai referensi pesanan Anda.', canvasWidth / 2, y + 32);
    ctx.textAlign = 'left';

    canvas.toBlob((blob) => {
      if (!blob) {
        toast('Gagal Membuat Struk', 'Coba ulangi beberapa saat lagi.');
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `Bakso-Ujo-${order.orderNumber.replace(/[^a-zA-Z0-9-]/g, '')}-Meja-${selectedTable}.png`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      toast('Struk Tersimpan', 'Struk PNG berhasil dibuat.');
    }, 'image/png');
  };

  const whatsappOrderUrl = supportPhone
    ? `https://wa.me/${supportPhone}?text=${encodeURIComponent(
      liveSubmittedOrder
        ? `Halo Bakso Ujo, saya ${liveSubmittedOrder.customerName || customerName}, order ${liveSubmittedOrder.orderNumber} Meja ${selectedTable}.`
        : `Halo ${profile.name}, saya ingin bertanya mengenai self-order.`,
    )}`
    : '';
  const socialLinks = (() => {
    const icon = (type: string) => type === 'WHATSAPP' ? <WhatsAppIcon className="h-5 w-5" />
      : type === 'INSTAGRAM' ? <InstagramIcon className="h-5 w-5" />
      : type === 'TIKTOK' ? <TikTokIcon className="h-5 w-5" />
      : type === 'MAPS' ? <MapsIcon className="h-5 w-5" />
      : <ExternalLink className="h-5 w-5" />;
    const list = brandLinks.map((link) => ({ key: link.id, kind: link.type, href: link.href, label: link.label || LANDING_LINK_META[link.type].label, icon: icon(link.type) }));
    if (whatsappOrderUrl && !brandLinks.some((l) => l.type === 'WHATSAPP')) list.unshift({ key: 'wa', kind: 'WHATSAPP', href: whatsappOrderUrl, label: 'WhatsApp', icon: icon('WHATSAPP') });
    return list;
  })();

  return (
    <div className={`theme-self-order so4 min-h-[100dvh] w-full font-sans text-[var(--so-text)] antialiased ${isDarkTheme ? 'so-dark' : ''}`} style={themeStyle as React.CSSProperties}>
      {localToast && (
        <div
          role="status"
          className="fixed left-1/2 top-4 z-[100] w-[min(92vw,420px)] -translate-x-1/2 rounded-2xl border border-[var(--so-border)] bg-[var(--so-surface)] px-4 py-3 text-center text-xs font-bold text-[var(--so-text)] shadow-[0_18px_55px_rgba(0,0,0,.22)] backdrop-blur-xl animate-slideUp"
        >
          {localToast}
        </div>
      )}

      <aside aria-hidden="true" className="so-desktop-aside">
        <img src={profile.logoUrl ? optimizeCloudinaryImage(profile.logoUrl, 200) : '/brand/app-icon.svg'} alt="" className="so-desktop-logo" loading="lazy" decoding="async" />
        <p className="so-desktop-name">{profile.name || currentBranch.name}</p>
        <p className="so-desktop-note">Pesan langsung dari meja. Pesanan masuk ke kasir dan dapur seketika.</p>
      </aside>

      <div data-sheet-open={Boolean(activeItemForCondiment) || undefined} className="so-app-frame relative mx-auto min-h-[100dvh] w-full max-w-[540px] overflow-hidden bg-[var(--so-canvas)] shadow-[0_0_70px_rgba(15,23,42,.08)]">
        {activeStep === 'LANDING' && isRestoring && (
          <main className="so-screen flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[var(--so-canvas)] px-6 text-center" role="status">
            <LoaderCircle className="h-8 w-8 animate-spin text-[var(--so-brand)]" />
            <p className="text-[15px] font-extrabold">Membuka pesanan kamu…</p>
          </main>
        )}

        {activeStep === 'LANDING' && !isRestoring && (
          <main className={`so-home so4-home min-h-[100dvh] pb-10 ${stepMotion}`}>
            <section className="so5-hero">
              <div className="so5-stage so4-rise" style={{ ['--d' as string]: '0ms' }}>
                <HeroSlideshow photos={heroPhotos} />
                <span aria-hidden="true" className="so5-stage-fade" />
                <div className="so5-topbar">
                  <span className="so5-brand">
                    <img src={profile.logoUrl ? optimizeCloudinaryImage(profile.logoUrl, 112) : '/brand/app-icon.svg'} alt="" decoding="async" />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-extrabold leading-tight">{profile.name || currentBranch.name}</span>
                      <span className="block truncate text-[11px] font-semibold opacity-75">{currentBranch.name}</span>
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {renderThemeToggle('hero')}
                    <span className="so5-status" data-open={serviceOpen}>
                      <span className="so5-status-dot" />{serviceOpen ? 'Buka' : 'Tutup'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="so5-copy">
                <span className="so5-greeting so4-rise" style={{ ['--d' as string]: '140ms' }}>{landingCopy.greeting} 👋{selectedTable ? ` · Meja ${selectedTable}` : ''}</span>
                <h1 className="so5-title" aria-label={`${heroTitle.lead} ${heroTitle.accent}`.trim()}>
                  {[...heroTitle.lead.split(/\s+/).filter(Boolean).map((word) => ({ word, accent: false })), ...heroTitle.accent.split(/\s+/).filter(Boolean).map((word) => ({ word, accent: true }))]
                    .map((part, index) => (
                      <span key={`${part.word}-${index}`} aria-hidden="true" className={`so5-word${part.accent ? ' so5-accent' : ''}`} style={{ ['--i' as string]: index }}>{part.word}{' '}</span>
                    ))}
                </h1>
                <p className="so5-subtitle so4-rise" style={{ ['--d' as string]: '260ms' }}>
                  {profile.landingSubheadline || 'Pesan langsung dari meja kamu. Pesanan masuk ke kasir & dapur seketika — tinggal duduk manis.'}
                </p>
                <button type="button" onClick={handleStartOrder} disabled={!serviceOpen} className="so5-cta so4-rise" style={{ ['--d' as string]: '320ms' }}>
                  <span className="so5-cta-label">{serviceOpen ? landingCopy.ctaLabel : 'Outlet sedang tutup'}</span>
                  <span className="so5-cta-knob"><ArrowRight className="h-5 w-5" /></span>
                </button>
                <p className="so5-cta-meta so4-rise" style={{ ['--d' as string]: '360ms' }}>
                  {availableMenuCount} menu{availableTables.length ? ` · ${availableTables.length} meja siap` : ''} · bayar di kasir
                </p>
              </div>
            </section>

            <section className="so-home-content so4-content">
              {deviceSession && (
                <div className="so4-session so4-inview">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-2.5 py-1 text-[11px] font-extrabold text-white">
                      <ShieldCheck className="h-3 w-3" /> Meja {deviceSession.tableNumber}
                    </span>
                    <span className="text-[11px] font-extrabold text-emerald-800">{deviceSession.orderNumber}</span>
                  </div>
                  <p className="mt-2.5 text-[14px] font-extrabold text-emerald-950">Hai {deviceSession.customerName}, {canAddMoreToActiveBill ? 'tagihan meja kamu masih terbuka' : 'ini pesanan terakhir kamu'}</p>
                  <p className="mt-1 text-[12px] font-semibold leading-relaxed text-emerald-800/80">{canAddMoreToActiveBill ? 'Tambah menu ke tagihan yang sama dari HP ini sampai pembayaran selesai di kasir.' : 'Status dan struknya masih bisa dibuka dari HP ini.'}</p>
                  <div className={`mt-3 grid gap-2 ${canAddMoreToActiveBill ? 'grid-cols-2' : ''}`}>
                    <button type="button" disabled={isResuming} onClick={() => void handleResumeActiveOrderStatus()} className="so4-ghost-btn">{isResuming ? 'Memuat…' : 'Lihat status'}</button>
                    {canAddMoreToActiveBill && <button type="button" onClick={handleStartAddonOrder} className="so4-solid-btn bg-emerald-600">+ Tambah pesanan</button>}
                  </div>
                </div>
              )}

              {!serviceOpen && (
                <div className="so4-notice so4-inview">
                  <span className="so4-notice-icon"><Clock3 className="h-4 w-4" /></span>
                  <div><p className="text-[13px] font-extrabold">Self-order sedang istirahat</p><p className="mt-0.5 text-[12px] font-medium leading-relaxed">Shift kasir belum dibuka. Hubungi petugas untuk memesan.</p></div>
                </div>
              )}

              {landingPromoList.length > 0 && (
                <LandingPromoCarousel promos={landingPromoList} title={landingCopy.promoTitle} fallbackImage={heroPhotos[0]?.src} />
              )}

              {googleReviewUrl && (
                <a href={googleReviewUrl} target="_blank" rel="noreferrer noopener" className="so4-review so4-inview">
                  <span className="so4-review-g"><GoogleIcon className="h-6 w-6" /></span>
                  <span className="min-w-0 flex-1">
                    <FiveStars className="so4-stars" />
                    <span className="mt-1 block text-[14px] font-extrabold leading-tight">{landingCopy.reviewTitle}</span>
                    <span className="mt-0.5 block text-[12px] font-semibold text-[var(--so-text-muted)]">{landingCopy.reviewNote}</span>
                  </span>
                  <span className="so4-review-go"><ChevronRight className="h-4 w-4" /></span>
                </a>
              )}

              <div className="so4-outlet so4-inview">
                <div className="flex items-start gap-3">
                  <span className="so4-outlet-pin"><MapsIcon className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-[14px] font-extrabold leading-tight">{currentBranch.name}</h2>
                    <p className="mt-1 line-clamp-2 text-[12px] font-semibold leading-relaxed text-[var(--so-text-muted)]">{currentBranch.address || profile.address}</p>
                  </div>
                </div>
                {socialLinks.length > 0 && (
                  <div className="so4-socials">
                    {socialLinks.map((link) => (
                      <a key={link.key} href={link.href} target="_blank" rel="noreferrer noopener" className="so4-social" data-kind={link.kind} aria-label={link.label}>
                        <span className="so4-social-icon">{link.icon}</span>
                        <span className="so4-social-label">{link.label}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-center pb-2 pt-1">
                <button type="button" onClick={() => void handleShare()} className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-[12px] font-extrabold text-[var(--so-text-muted)]"><Share2 className="h-3.5 w-3.5" /> Bagikan halaman ini</button>
              </div>
            </section>
          </main>
        )}

        {activeStep === 'TABLE_INPUT' && (
          <main className={`so-screen so-identity min-h-[100dvh] bg-[var(--so-canvas)] px-[18px] pb-8 pt-5 sm:px-5 ${stepMotion}`}>
            <header className="flex items-center justify-between">
              <button type="button" onClick={() => setActiveStep('LANDING')} aria-label="Kembali ke halaman awal" className="so-icon-button"><ArrowLeft className="h-4 w-4" /></button>
              <span className="text-[12px] font-extrabold text-[var(--so-brand)]">Identitas Pesanan</span>
              <div className="flex items-center gap-2">
                {renderThemeToggle('header')}
                <span className="rounded-full border border-[var(--so-border)] bg-[var(--so-surface)] px-3 py-1.5 text-[11px] font-extrabold text-[var(--so-brand)]">1 / 3</span>
              </div>
            </header>
            <SelfOrderStepProgress step={1} />

            <section className="pb-7 pt-10 text-center">
              <span className="mx-auto flex h-[52px] w-13 items-center justify-center rounded-[1.1rem] bg-[var(--so-brand)] text-white so-brand-shadow"><UserRound className="h-5 w-5" /></span>
              <h2 className="mt-5 text-[25px] font-extrabold leading-tight tracking-[-.04em]">Siap pesan dari meja kamu?</h2>
              <p className="mx-auto mt-2 max-w-[310px] text-[13px] font-semibold leading-relaxed text-[var(--so-text-muted)]">Isi nama dan nomor meja sesuai QR atau nomor yang diberikan kasir.</p>
              {initialTableNumber && <p className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-extrabold text-emerald-800"><QrCode className="h-3.5 w-3.5" /> Meja {initialTableNumber} terdeteksi dari QR</p>}
            </section>

            <section className="so-card so-tint-card space-y-4 p-5">
              {tableErrorMsg && (
                <div role="alert" className="flex gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-3.5 animate-shake"><Info className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" /><p className="text-[12px] font-bold leading-relaxed text-rose-700">{tableErrorMsg}</p></div>
              )}

              <label className="block">
                <span className="so-field-label">Nama kamu</span>
                <div className="so-field-shell"><UserRound className="h-4 w-4 shrink-0 text-[var(--so-brand)]" /><input autoComplete="name" value={customerName} onChange={(event) => setCustomerName(event.target.value.slice(0, 60))} placeholder="Contoh: Gugun" className="so-native-input min-w-0 flex-1 border-0 bg-transparent py-4 text-[13px] font-bold text-[var(--so-text)] outline-none ring-0 placeholder:text-[var(--so-text-faint)]" /></div>
              </label>

              <label className="block">
                <span className="so-field-label">Nomor meja</span>
                <div className="so-field-shell p-2 pl-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--so-brand-soft)] text-sm font-extrabold text-[var(--so-brand)]">#</span>
                  <input inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={selectedTable} onChange={(event) => {setSelectedTable(event.target.value.replace(/[^0-9]/g, '').slice(0, 4)); setTableErrorMsg('');}} placeholder="Nomor meja" className="so-native-input min-w-0 flex-1 border-0 bg-transparent px-1 py-2 text-[16px] font-extrabold text-[var(--so-text)] outline-none ring-0 placeholder:text-[12px] placeholder:font-semibold placeholder:text-[var(--so-text-faint)]" />
                  <span className={`mr-1 rounded-full px-2.5 py-1.5 text-[10px] font-extrabold uppercase ${tableInputStatus.className}`}>{tableInputStatus.label}</span>
                </div>
                <p className="mt-2 flex items-start gap-1.5 text-[11px] font-semibold leading-relaxed text-[var(--so-text-muted)]"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Ketersediaan meja diperiksa lagi saat pesanan dikirim.</p>
              </label>

              <button type="button" onClick={() => void handleProceedToMenu()} disabled={!canProceedToMenu} className="so-primary-button group disabled:cursor-not-allowed disabled:opacity-45">{isCheckingTable ? 'Memeriksa meja…' : 'Mulai pilih menu'} <ArrowRight className="h-4 w-4 transition group-active:translate-x-0.5" /></button>
            </section>
            <p className="mt-5 text-center text-[11px] font-semibold leading-relaxed text-[var(--so-text-muted)]">{landingCopy.footerNote || <>Khusus dine-in. Untuk item yang ingin dibungkus, tulis pada <span className="font-extrabold text-[var(--so-brand)]">catatan item</span>.</>}</p>
          </main>
        )}

        {activeStep === 'MENU' && (
          <main className={`so-screen so-menu flex h-[100dvh] flex-col overflow-hidden bg-[var(--so-canvas)] ${stepMotion}`}>
            <header className="so-menu-header z-20 shrink-0 bg-[var(--so-surface)] px-4 pb-3 pt-[max(.9rem,env(safe-area-inset-top))] backdrop-blur-xl">
              <div className="flex items-center gap-2.5">
                <button type="button" onClick={() => { if (isAddonMode && submittedOrderId) { setIsAddonMode(false); setCartItems([]); setActiveStep('ORDER_SUCCESS'); } else if (isAddonMode) { setIsAddonMode(false); setCartItems([]); setActiveStep('LANDING'); } else { setActiveStep('TABLE_INPUT'); } }} aria-label="Kembali" className="so-icon-button"><ArrowLeft className="h-4 w-4" /></button>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[11px] font-bold text-[var(--so-text-muted)]">{isAddonMode ? `Tambah ke tagihan ${deviceSession?.orderNumber || ''}` : `${profile.name} · Meja ${selectedTable}`}</p>
                  <h2 className="truncate text-[17px] font-extrabold tracking-[-.02em]">{isAddonMode ? 'Tambah menu' : `Hai ${customerName}, mau makan apa?`}</h2>
                </div>
                {renderThemeToggle('header')}
                <span className="flex h-10 min-w-10 items-center justify-center rounded-full bg-[var(--so-brand-soft)] px-3 text-[12px] font-extrabold text-[var(--so-brand)]">#{selectedTable}</span>
              </div>
              <div className="relative mt-3">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--so-text-faint)]" />
                <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Cari bakso, mie, minuman…" enterKeyHint="search" className="so-native-input h-11 w-full rounded-full border border-[var(--so-border)] bg-[var(--so-surface-soft)] pl-10 pr-10 text-[13px] font-semibold text-[var(--so-text)] outline-none transition placeholder:font-medium placeholder:text-[var(--so-text-faint)] focus:border-[var(--so-brand)] focus:bg-[var(--so-surface)]" />
                {searchQuery && <button type="button" onClick={() => setSearchQuery('')} aria-label="Hapus pencarian menu" className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--so-surface-muted)] text-[var(--so-text-soft)]"><X className="h-3.5 w-3.5" /></button>}
              </div>
              <div className="so-snap-row -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
                {categoryOptions.map((category) => (
                  <button key={category.key} type="button" data-active={selectedCategory === category.key} onClick={() => setSelectedCategory(category.key)} className="so-chip shrink-0 snap-start"><span aria-hidden="true" className="so4-chip-emoji">{category.emoji}</span>{category.label}</button>
                ))}
              </div>
              {!isAddonMode && <SelfOrderStepProgress step={2} />}
            </header>

            <div className="so-menu-list flex-1 overflow-y-auto overscroll-contain px-4 pb-32 pt-4">
              <div className="mb-3 flex items-baseline justify-between">
                <h3 className="text-[15px] font-extrabold tracking-[-.01em]">{categoryOptions.find((category) => category.key === selectedCategory)?.label || 'Semua menu'}</h3>
                <span className="text-[12px] font-semibold text-[var(--so-text-muted)]">{filteredAvailableCount} tersedia</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {filteredMenu.map((item, index) => {
                  const qty = getItemCartQty(item.id);
                  const soldOut = item.isAvailable === false;
                  return (
                    <article key={item.id} data-selected={qty > 0} data-soldout={soldOut} className="so-product-card" style={{['--so-stagger' as string]: `${Math.min(index, 9) * 32}ms`}}>
                      <button type="button" onClick={(event) => handleItemClick(item, event.currentTarget.querySelector('.so-photo-stage') as HTMLElement | null)} disabled={soldOut} className="flex h-full flex-col text-left disabled:cursor-not-allowed">
                        <div className="so-photo-stage">
                          {item.image
                            ? <img src={optimizeCloudinaryImage(item.image, 360)} alt={item.name} loading={index < 2 ? 'eager' : 'lazy'} decoding="async" fetchPriority={index === 0 ? 'high' : 'auto'} data-fade onLoad={(event) => { event.currentTarget.dataset.loaded = '1'; }} />
                            : <div className="flex h-full items-center justify-center"><Utensils className="h-8 w-8 text-[var(--so-text-faint)]" /></div>}
                          {soldOut
                            ? <span className="absolute left-2.5 top-2.5 rounded-full bg-black/80 px-2.5 py-1 text-[11px] font-bold text-white backdrop-blur-sm">Habis</span>
                            : <span className="so-add-fab" data-active={qty > 0}>{qty > 0 ? <><Check className="h-3.5 w-3.5 stroke-[3]" />{qty}</> : <Plus className="h-4 w-4 stroke-[2.6]" />}</span>}
                        </div>
                        <div className="flex flex-1 flex-col px-3 pb-3 pt-2.5">
                          <h4 className="line-clamp-2 text-[14px] font-bold leading-[1.3] text-[var(--so-text)]">{item.name}</h4>
                          {item.description && <p className="mt-0.5 line-clamp-1 text-[11.5px] font-medium text-[var(--so-text-muted)]">{item.description}</p>}
                          <p data-price className={`mt-auto pt-1.5 text-[14px] font-extrabold ${soldOut ? 'text-[var(--so-text-faint)]' : 'text-[var(--so-text)]'}`}>{formatMoney(item.price)}</p>
                        </div>
                      </button>
                    </article>
                  );
                })}
              </div>

              {filteredMenu.length === 0 && <div className="py-16 text-center"><span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[var(--so-surface-soft)]"><Search className="h-6 w-6 text-[var(--so-text-faint)]" /></span><p className="mt-3 text-[14px] font-bold">Menu tidak ditemukan</p><p className="mt-1 text-[12px] font-medium text-[var(--so-text-muted)]">Coba kata kunci atau kategori lain.</p><button type="button" onClick={() => {setSearchQuery(''); setSelectedCategory('ALL');}} className="mt-4 rounded-full bg-[var(--so-brand-soft)] px-4 py-2 text-[12px] font-extrabold text-[var(--so-brand-strong)]">Tampilkan semua menu</button></div>}
            </div>

            {totalCartQty > 0 && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                <button type="button" onClick={() => setActiveStep('CART')} className="so-floating-island so-island-enter pointer-events-auto flex w-full items-center gap-3 p-2.5 pl-3 text-white">
                  <span key={totalCartQty} className="so-cart-pop flex h-10 min-w-10 items-center justify-center rounded-full bg-[var(--so-brand)] px-2 text-[14px] font-extrabold text-white">{totalCartQty}</span>
                  <span className="min-w-0 flex-1 text-left"><span className="block text-[11px] font-semibold text-white/60">{totalCartQty} item di keranjang</span><span key={totalAmount} data-price className="so5-tick block text-[16px] font-extrabold">{formatMoney(totalAmount)}</span></span>
                  <span className="flex h-10 items-center gap-1 rounded-full bg-white px-4 text-[13px] font-extrabold text-[var(--so-ink)]">Lanjut <ChevronRight className="h-4 w-4" /></span>
                </button>
              </div>
            )}
          </main>
        )}

        {activeStep === 'CART' && (
          <main className={`so-screen so-cart flex h-[100dvh] flex-col overflow-hidden bg-[var(--so-canvas)] ${stepMotion}`}>
            <header className="so-cart-header z-20 shrink-0 border-b border-[var(--so-border)] bg-[var(--so-surface)] px-4 pb-3 pt-[max(.9rem,env(safe-area-inset-top))]">
              <div className="flex items-center gap-2.5">
                <button type="button" onClick={() => setActiveStep('MENU')} aria-label="Kembali ke daftar menu" className="so-icon-button"><ArrowLeft className="h-4 w-4" /></button>
                <div className="min-w-0 flex-1"><p className="truncate text-[11px] font-bold text-[var(--so-text-muted)]">{customerName} · Meja {selectedTable} · {currentBranch.code || currentBranch.name}</p><h2 className="text-[17px] font-extrabold tracking-[-.02em]">Cek pesanan kamu</h2></div>
                {renderThemeToggle('header')}
                <span className="flex h-10 min-w-10 items-center justify-center rounded-full bg-[var(--so-brand-soft)] px-3 text-[12px] font-extrabold text-[var(--so-brand)]">#{selectedTable}</span>
              </div>
              <SelfOrderStepProgress step={3} />
            </header>

            <div className="so-cart-list flex-1 space-y-4 overflow-y-auto p-4 pb-36">

              <section className="space-y-3">
                <div className="flex items-baseline justify-between gap-3"><h3 className="text-[15px] font-extrabold tracking-[-.01em]">{totalCartQty} item</h3><button type="button" onClick={() => setActiveStep('MENU')} className="inline-flex items-center gap-1 rounded-full bg-[var(--so-brand-soft)] px-3 py-1.5 text-[12px] font-bold text-[var(--so-brand-strong)]"><Plus className="h-3.5 w-3.5" /> Tambah menu</button></div>

                {cartItems.map((item, cartIndex) => {
                  const menu = menuItems.find((menuItem) => menuItem.id === item.menuId);
                  const noteExpanded = Boolean(item.notes) || expandedNoteIds.has(item.id);
                  return (
                    <article key={item.id} className="so-card so5-cart-item p-3.5" style={{ ['--i' as string]: Math.min(cartIndex, 8) }}>
                      <div className="flex items-start gap-3">
                        <div className="so-photo-stage h-[68px] w-[68px] shrink-0 rounded-2xl">{menu?.image ? <img src={optimizeCloudinaryImage(menu.image, 220)} alt="" loading="lazy" /> : <div className="flex h-full items-center justify-center"><Utensils className="h-5 w-5 text-[var(--so-text-faint)]" /></div>}</div>
                        <div className="min-w-0 flex-1"><p className="text-[14px] font-bold leading-snug">{item.menuName}</p>{item.selectedCondiments?.length ? <p className="mt-0.5 line-clamp-3 text-[12px] font-medium leading-snug text-[var(--so-text-muted)]">{item.selectedCondiments.map((group) => `${prettyOption(group.groupName)}: ${group.options.map(prettyOption).join(', ')}`).join(' · ')}</p> : null}<p data-price className="mt-1 text-[14px] font-extrabold">{formatMoney(item.price * item.quantity)}</p></div>
                        <div className="so-stepper so-stepper-sm self-end"><button type="button" onClick={() => handleUpdateQty(item.id, -1)} aria-label={`Kurangi ${item.menuName}`}><Minus className="h-3.5 w-3.5" /></button><span key={item.quantity} className="so5-tick w-5 text-center text-[13px] font-extrabold tabular-nums">{item.quantity}</span><button type="button" onClick={() => handleUpdateQty(item.id, 1)} aria-label={`Tambah ${item.menuName}`}><Plus className="h-3.5 w-3.5" /></button></div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--so-border)] pt-3">
                        <button type="button" onClick={() => handleConfigureItem(item)} className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--so-brand-strong)]"><Pencil className="h-3 w-3" /> Ubah pilihan</button>
                        <button type="button" onClick={() => toggleItemNote(item.id)} className="text-[12px] font-bold text-[var(--so-text-soft)]">{noteExpanded ? 'Tutup catatan' : '+ Tambah catatan item'}</button>
                      </div>

                      {item.quantity > 1 && <button type="button" onClick={() => splitCartItemIntoSinglePortions(item.id)} className="mt-3 w-full rounded-xl border border-dashed border-[var(--so-border)] bg-[var(--so-surface-soft)] px-3 py-2 text-[11px] font-extrabold text-[var(--so-text-soft)]">Pisahkan {item.quantity} porsi untuk catatan berbeda</button>}

                      {noteExpanded && <label className="mt-3 block"><span className="mb-1.5 flex items-center justify-between text-[11px] font-extrabold text-[var(--so-text-faint)]"><span>Catatan item</span><span>{item.notes?.length || 0}/240</span></span><textarea value={item.notes || ''} onChange={(event) => handleUpdateItemNote(item.id, event.target.value)} rows={2} placeholder="Contoh: dibungkus, kuah dipisah, tanpa sawi..." className="so-native-textarea w-full resize-none rounded-xl border border-[var(--so-border)] bg-[var(--so-surface-soft)] px-3 py-2.5 text-[12px] font-semibold text-[var(--so-text)] outline-none transition focus:border-[var(--so-brand-weak)] focus:bg-[var(--so-surface)]" /></label>}
                    </article>
                  );
                })}
              </section>

              <section className="so-card p-4">
                <button type="button" onClick={() => setShowGeneralNote((value) => !value)} className="flex w-full items-center justify-between gap-3 text-left"><span><span className="block text-[12px] font-extrabold">Catatan umum pesanan</span><span className="mt-0.5 block text-[11px] font-semibold text-[var(--so-text-muted)]">Opsional · misalnya antar bersamaan.</span></span><ChevronRight className={`h-4 w-4 text-[var(--so-text-faint)] transition ${showGeneralNote ? 'rotate-90' : ''}`} /></button>
                {(showGeneralNote || orderNotes) && <textarea value={orderNotes} onChange={(event) => setOrderNotes(event.target.value.slice(0, 500))} rows={2} placeholder="Contoh: antar bersamaan..." className="so-native-textarea mt-3 w-full resize-none rounded-xl border border-[var(--so-border)] bg-[var(--so-surface-soft)] px-3 py-2.5 text-[12px] font-semibold text-[var(--so-text)] outline-none focus:border-[var(--so-brand-weak)] focus:bg-[var(--so-surface)]" />}
              </section>

              <div className="flex gap-3 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3.5 text-emerald-900"><Wifi className="mt-0.5 h-4 w-4 shrink-0" /><div><p className="text-[12px] font-extrabold">Langsung masuk ke kasir &amp; dapur</p><p className="mt-1 text-[11px] font-medium leading-relaxed text-emerald-800/70">Self-order khusus dine-in. Pembayaran dilakukan kepada kasir.</p></div></div>
            </div>

            <footer className="so-cart-footer fixed inset-x-0 bottom-0 z-30 mx-auto max-w-[540px] border-t border-[var(--so-border)] bg-[var(--so-surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"><div className="mb-3 flex items-end justify-between"><span className="text-[13px] font-semibold text-[var(--so-text-muted)]">Total · bayar di kasir</span><span key={totalAmount} data-price className="so5-tick text-[20px] font-extrabold tracking-tight text-[var(--so-text)]">{formatMoney(totalAmount)}</span></div><button type="button" onClick={handleLaunchSubmit} disabled={isSubmitting || isLaunching || !cartItems.length} data-launching={isLaunching || undefined} className="so-primary-button so5-send-button disabled:cursor-wait disabled:opacity-55"><span className="so5-send-label">Ya, kirim pesanan</span><span className="so5-send-arrow"><ArrowRight className="h-4 w-4" /></span></button></footer>
          </main>
        )}

        {activeStep === 'SENDING' && (
          <main className={`so-screen so5-sending relative flex min-h-[100dvh] flex-col items-center justify-center overflow-hidden bg-[var(--so-canvas)] px-6 text-center ${stepMotion}`} aria-live="polite">
            <div aria-hidden="true" className="so5-printer">
              <span className="so5-steam"><i /><i /><i /></span>
              <span className="so5-printer-body"><ChefHat className="h-6 w-6" /><span className="so5-printer-led" /></span>
              <span className="so5-printer-slot" />
              <div className="so5-ticket">
                <span className="so5-ticket-head" />
                {cartItems.slice(0, 4).map((item) => <span key={item.id} className="so5-ticket-line"><b>{item.quantity}×</b><i /></span>)}
                <span className="so5-ticket-cut" />
              </div>
            </div>
            <p className="so5-sending-kicker">Mengirim ke kasir</p>
            <h2 className="mt-2 text-[22px] font-extrabold tracking-[-.04em]">Mengirim pesanan…</h2>
            <p className="mt-2 max-w-[280px] text-[12.5px] font-medium leading-relaxed text-[var(--so-text-muted)]">Jangan tutup halaman sampai pesanan terkirim.</p>
            <ol className="so5-send-steps" aria-hidden="true">
              {['Pesanan dirapikan', 'Dikirim ke kasir', 'Menunggu kasir menerima'].map((label, index) => (
                <li key={label} style={{ ['--i' as string]: index }}><span className="so5-send-dot"><Check className="h-3 w-3 stroke-[3.5]" /></span>{label}</li>
              ))}
            </ol>
            <div className="mt-7 flex items-center gap-2 rounded-full border border-[var(--so-border)] bg-[var(--so-surface)] px-4 py-2.5 text-[11px] font-bold text-[var(--so-text-muted)]"><ShieldCheck className="h-3.5 w-3.5 text-emerald-500" /> Proteksi duplikasi aktif</div>
          </main>
        )}

        {activeStep === 'ORDER_SUCCESS' && (
          <main className={`so-screen so-success min-h-[100dvh] bg-[var(--so-canvas)] px-[18px] pb-8 pt-5 sm:px-5 ${stepMotion}`}>
            <OrderProgressCard
              stage={orderStage}
              orderNumber={liveSubmittedOrder?.orderNumber}
              tableNumber={selectedTable || liveSubmittedOrder?.tableNumber}
              branchName={currentBranch.name}
              isPaid={isSubmittedPaid}
              headerAction={renderThemeToggle('hero')}
              onCallCashier={() => void handleServiceRequest('CALL_WAITER')}
              isCalling={serviceSending === 'CALL_WAITER'}
              callCooldown={serviceCooldown}
            />

            <section className="so-card so5-card-rise mt-4 p-4" style={{ ['--d' as string]: '240ms' }}>
              <div className="flex items-center justify-between border-b border-[var(--so-border)] pb-3"><div className="flex items-center gap-2"><Receipt className="h-4 w-4 text-[var(--so-brand)]" /><p className="text-[12px] font-extrabold">Struk Pesanan</p></div><span className="text-[11px] font-extrabold text-[var(--so-text-muted)]">{submittedItemCount} item</span></div>
              <div className="divide-y divide-[var(--so-border)]">{(liveSubmittedOrder?.items || cartItems).map((item) => <div key={item.id} className="flex items-start gap-3 py-3"><span className="flex h-7 min-w-7 items-center justify-center rounded-lg bg-[var(--so-surface-soft)] text-[11px] font-extrabold text-[var(--so-text-soft)]">{item.quantity}×</span><div className="min-w-0 flex-1"><p className="text-[12px] font-extrabold">{item.menuName}</p>{item.selectedCondiments?.map((group) => <p key={`${item.id}-${group.groupName}`} className="mt-1 text-[11px] font-medium text-[var(--so-text-muted)]">{prettyOption(group.groupName)}: {group.options.map(prettyOption).join(', ')}</p>)}{item.notes && <p className="mt-1 text-[11px] font-bold text-[var(--so-brand)]">Catatan: {item.notes}</p>}</div><span className="text-[12px] font-extrabold">{formatMoney(item.price * item.quantity)}</span></div>)}</div>
              {liveSubmittedOrder?.notes && <div className="rounded-xl bg-[var(--so-surface-soft)] px-3 py-2 text-[11px] font-medium text-[var(--so-text-soft)]">Catatan umum: {liveSubmittedOrder.notes}</div>}
              <div className="mt-3 flex items-end justify-between border-t border-dashed border-[var(--so-border)] pt-3"><span className="so-meta-label">{liveSubmittedOrder?.paymentStatus === 'PAID' ? 'Total · LUNAS' : 'Total Tagihan'}</span><span className="text-[17px] font-extrabold text-[var(--so-text)]">{formatMoney(liveSubmittedOrder?.total || totalAmount)}</span></div>
            </section>

            {canAddMoreToActiveBill && liveSubmittedOrder?.paymentStatus !== 'PAID' ? (
              <section className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/90 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-extrabold text-emerald-700">Perangkat Terverifikasi · Meja {selectedTable}</p>
                    <p className="mt-1 text-[12px] font-extrabold text-emerald-950">Mau tambah minuman atau porsi lagi?</p>
                    <p className="mt-0.5 text-[11px] font-semibold leading-relaxed text-emerald-800/80">Tambahan langsung masuk ke tagihan yang sama. Akses otomatis terkunci begitu tagihan selesai dibayar.</p>
                  </div>
                  <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-600" />
                </div>
                <button
                  type="button"
                  onClick={handleStartAddonOrder}
                  className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-[12px] font-extrabold text-white shadow-sm transition active:scale-[.988]"
                >
                  <Plus className="h-4 w-4" /> Tambah Pesanan ke Meja {selectedTable}
                </button>
              </section>
            ) : liveSubmittedOrder?.paymentStatus === 'PAID' ? (
              <section className="mt-4 flex items-center gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 text-emerald-900">
                <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-600" />
                <div>
                  <p className="text-[12px] font-extrabold">Tagihan Sudah Lunas — Terima Kasih!</p>
                  <p className="text-[11px] font-semibold text-emerald-800/80">Sesi perangkat untuk meja ini telah ditutup otomatis.</p>
                </div>
              </section>
            ) : null}

            {liveSubmittedOrder && liveSubmittedOrder.paymentStatus !== 'PAID' && liveSubmittedOrder.status !== 'CANCELLED' && (
              <section className="so-card so5-card-rise mt-4 p-4" style={{ ['--d' as string]: '280ms' }}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="so-meta-label">Butuh bantuan?</p>
                    <p className="mt-1 text-[12px] font-extrabold">Panggil kasir / pelayan ke meja {selectedTable || liveSubmittedOrder.tableNumber}</p>
                    <p className="mt-1 text-[11px] font-semibold leading-relaxed text-[var(--so-text-muted)]">Panggilan masuk ke kasir. Hanya HP pemesan awal yang dapat menambah pesanan ke tagihan ini; perangkat lain akan ditolak.</p>
                  </div>
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--so-brand-soft)] text-[var(--so-brand)]"><BellRing className="h-5 w-5" /></span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {([
                    { type: 'CALL_WAITER' as const, label: 'Panggil Kasir' },
                    { type: 'BILL' as const, label: 'Minta Bill' },
                    { type: 'OTHER' as const, label: 'Bantuan Lain' },
                  ]).map((action) => (
                    <button
                      key={action.type}
                      type="button"
                      disabled={Boolean(serviceSending) || serviceCooldown}
                      onClick={() => void handleServiceRequest(action.type)}
                      className="flex min-h-11 items-center justify-center rounded-xl border border-[var(--so-border-strong)] bg-[var(--so-surface)] px-2 py-2 text-center text-[11px] font-extrabold text-[var(--so-text)] transition active:scale-[.98] disabled:opacity-50"
                    >
                      {serviceSending === action.type ? <LoaderCircle className="h-4 w-4 animate-spin" /> : action.label}
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[10.5px] font-semibold leading-relaxed text-[var(--so-text-muted)]">
                  {serviceCooldown ? 'Panggilan terkirim — kasir/pelayan segera datang. Tunggu ±45 detik sebelum memanggil lagi.' : 'Gunakan tombol ini bila ingin memesan lewat kasir atau meminta bill.'}
                </p>
              </section>
            )}

            <section className="so5-card-rise mt-4 grid grid-cols-2 gap-3" style={{ ['--d' as string]: '320ms' }}>
              <button type="button" onClick={handleSaveReceiptPng} className="so-action-card"><Download className="h-5 w-5 text-[var(--so-brand)]" /><span>Simpan Struk PNG</span></button>
              <a href={whatsappOrderUrl || undefined} onClick={(event) => {if (!whatsappOrderUrl) event.preventDefault();}} target="_blank" rel="noreferrer" className={`so-action-card ${whatsappOrderUrl ? '' : 'pointer-events-none opacity-50'}`}><MessageCircle className="h-5 w-5 text-emerald-600" /><span>WhatsApp Kami</span></a>
              <a href={googleReviewUrl || undefined} onClick={(event) => {if (!googleReviewUrl) event.preventDefault();}} target="_blank" rel="noreferrer" className={`so-action-card ${googleReviewUrl ? '' : 'pointer-events-none opacity-50'}`}><FiveStars className="so4-stars so4-stars-sm" /><span>{landingCopy.reviewTitle}</span></a>
              <button type="button" onClick={() => void handleShare()} className="so-action-card"><Share2 className="h-5 w-5 text-[var(--so-text-soft)]" /><span>Bagikan Pesanan</span></button>
            </section>

            <button type="button" onClick={handleResetToLanding} className="mt-3 flex w-full items-center justify-center gap-2 rounded-[1.25rem] border border-[var(--so-border-strong)] bg-[var(--so-ink)] py-4 text-[12px] font-extrabold text-white shadow-[0_10px_24px_rgba(15,23,42,.12)] transition active:scale-[.988]"><Home className="h-4 w-4" /> Kembali ke Landing Page</button>
            {googleReviewUrl && <a href={googleReviewUrl} target="_blank" rel="noreferrer" className="mt-3 flex items-center justify-center gap-1.5 py-2 text-[11px] font-bold text-[var(--so-text-muted)]">Bagikan pengalaman makanmu <ExternalLink className="h-3 w-3" /></a>}
          </main>
        )}
      </div>

      <CondimentSelectionModal
        isOpen={Boolean(activeItemForCondiment)}
        onClose={() => {setActiveItemForCondiment(null); setEditingCartItemId(null);}}
        menuItem={activeItemForCondiment}
        condimentGroups={condimentGroups}
        onConfirm={handleConfirmCondiments}
        initialSelectedCondiments={cartItems.find((item) => item.id === editingCartItemId)?.selectedCondiments}
        initialNotes={cartItems.find((item) => item.id === editingCartItemId)?.notes}
        onShowToast={toast}
        visualMode="SELF_ORDER"
        allowQuantity={!editingCartItemId}
        darkMode={isDarkTheme}
        themeStyle={themeStyle as React.CSSProperties}
      />
    </div>
  );
};
