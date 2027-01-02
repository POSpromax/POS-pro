/**
 * @license
 * Apache-2.0
 * Nusantara POS & Resto Full-Stack System
 */

import React, { useState, useEffect, useRef, useCallback, useMemo, Suspense, lazy } from 'react';
import { AlertTriangle, Award, CalendarClock, CalendarDays, CheckCircle2, FileCheck2, Users, WalletCards } from 'lucide-react';
import { Sidebar } from './components/Navigation/Sidebar';
import { HeaderBar } from './components/Navigation/HeaderBar';
import { PinAuthModal } from './components/Auth/PinAuthModal';
import { PaymentModal, type MerchantPaymentDetails, type SettlementRequest } from './components/POS/PaymentModal';
import { ThermalReceiptModal } from './components/Printer/ThermalReceiptModal';
import { buildJointReceipt, tenderChange } from './utils/billSettlement';
import type { SplitBillRequest } from './components/POS/SplitBillModal';
import { CustomerTableManagementModal, type AvailabilityTab } from './components/SelfOrder/CustomerTableManagementModal';
import { QuickTableModal } from './components/Tables/QuickTableModal';
import { QrLabelPrintModal } from './components/Tables/QrLabelPrintModal';
import { playNewOrderSound, playSelfOrderAlertSound, announceCustomerOrder, isAudioReady, subscribeAudioReady, unlockAudioNow, setNotificationVolume } from './utils/audioNotification';
import { BluetoothPrinterService, type KitchenTicketStation, type ZReportData } from './services/bluetoothPrinter';

import {
  MenuItem,
  RawMaterial,
  RestaurantTable,
  Branch,
  Order,
  Shift,
  ExpenseIncomeRecord,
  AttendanceRecord,
  PrinterConfig,
  RestaurantProfile,
  UserAccount,
  PaymentMethod,
  OrderStatus,
  CondimentGroup,
  AccessControlRule,
  BranchOperationalConfig
} from './types/pos';
import { DBStorage } from './services/dbStorage';
import { INITIAL_BRANCHES } from './data/initialData';
import { cloudReadiness, demoModeAllowed } from './lib/runtimeEnv';
import { getSupabase } from './lib/supabase';
import { getTerminalPrinterConfig, saveTerminalPrinterConfig } from './lib/terminalPrinterConfig';
import { watchSessionExpiry } from './lib/sessionGuard';
import { PWAUpdatePrompt } from './components/System/PWAUpdatePrompt';
import { HrNotificationBell } from './components/Navigation/HrNotificationBell';
import { IncomingOrderBell, type IncomingOrderEntry } from './components/Navigation/IncomingOrderBell';
import { TableServiceBell } from './components/Tables/TableServiceBell';
import { disableNativeInbox, ringNativeOrderAlert, stopNativeOrderAlert } from './services/hrNotificationService';
import { cloudSignOut } from './services/authService';
import {
  createCloudStaff,
  deactivateCloudStaff,
  listCloudStaff,
  updateCloudStaff,
  updateCloudStaffPermissions,
} from './services/staffService';
import { AttendanceSessionError, listCloudAttendance, saveCloudAttendance } from './services/attendanceService';
import { deleteCloudMenuItem, deleteCloudRawMaterial, listCloudCatalog, listCloudRawMaterials, saveCloudMenuItem, saveCloudRawMaterial, updateCloudMenuAvailability } from './services/catalogService';
import { deleteCloudCondimentGroup, listCloudCondiments, saveCloudCondimentGroup, updateCloudOptionAvailability } from './services/condimentService';
import { applyUnavailableOptions, countUnavailableOptions, setOptionsAvailability } from './utils/condimentUtils';
import { acceptCloudOrder, getCloudOrder, getCloudOrdersByIds, listCloudOrders, listCloudOrdersForReport, listCloudOrdersForShiftAudit, listCloudOrdersSince, payCloudOrder, settleCloudOrders, splitCloudOrder, submitCloudOrder, subscribeCloudOrders, updateCloudOrderStatus, RealtimeConnectionState } from './services/orderService';
import { getCloudActiveShift, listCloudShiftHistory, openCloudShift, closeCloudShift, subscribeCloudShift, ShiftServiceError } from './services/shiftService';
import { subscribeBranchOperations } from './services/operationalRealtimeService';
import { selectCashierShiftOrders, selectKitchenDisplayOrders } from './utils/orderQueue';
import { getPublicCatalogContext, getPublicSelfOrderStatus } from './services/publicCatalogService';
import { createCloudTable, listCloudTables, setAllCloudTablesEnabled, updateCloudTableSession } from './services/tableService';
import { defaultBranchOperationalConfig, getCloudBranchOperationalConfig, saveCloudBranchOperationalConfig } from './services/branchConfigService';
import { getCloudAttendanceConfig, getCloudTenantBrand, saveCloudTenantBrand } from './services/tenantConfigService';
import { listCloudExpenseRecords, saveCloudExpenseRecord } from './services/expenseService';
import { createCloudBranch, listCloudBranches } from './services/branchService';
import { formatOrderLabel } from './utils/orderNumber';
import { createIncomingOrderTracker, isIncomingSettled, needsStaffAcceptance, observeIncomingOrders, type IncomingOrderTracker } from './utils/orderIncomingRules';
import { buildBranchSelfOrderUrl } from './utils/selfOrderUrl';
import { normalizeBranchId } from './utils/branchId';
import { recoverFromAssetVersionError } from './utils/versionRecovery';
import { BranchRuntimeGuard } from './utils/branchRuntime';
import { applyKitchenProgress, applyOrderSnapshot, hasUnsavedOrderChanges, isFailureNotice, itemIdsOf, sameItemContent, sameItemIds, upsertOrder } from './utils/orderSync';
import { keepMenuMasterStock, withEffectiveMenuStock } from './utils/menuStock';
import {
  formatOrderPayment,
  formatPaymentMethodLabel,
  paidByMethod,
  paidNonCash,
  isOnlineMerchantOrder,
  normalizeOnlineMerchantChannel,
  ONLINE_MERCHANT_META,
  resolveOrderMerchantChannel,
} from './utils/merchantChannel';
import { INCREMENTAL_ORDER_SYNC_LIMIT } from './shared/orderSync';

const lazyWithVersionRecovery = <T extends React.ComponentType<any>>(
  key: string,
  importer: () => Promise<{ default: T }>,
) => lazy(async () => {
  try {
    const module = await importer();
    sessionStorage.removeItem(`omnipos_chunk_recovery_${key}`);
    return module;
  } catch (error) {
    const started = await recoverFromAssetVersionError(error);
    if (started) {
      return new Promise<never>(() => undefined);
    }
    throw error;
  }
});

const KitchenDisplayView = lazyWithVersionRecovery('kds', () => import('./components/KDS/KitchenDisplayView').then((m) => ({ default: m.KitchenDisplayView })));
const CashierView = lazyWithVersionRecovery('pos', () => import('./components/POS/CashierView').then((m) => ({ default: m.CashierView })));
const AttendanceHrPanel = lazyWithVersionRecovery('attendance-hr', () => import('./components/Attendance/AttendanceHrPanel').then((m) => ({ default: m.AttendanceHrPanel })));
const CustomerSelfOrderModal = lazyWithVersionRecovery('self-order-modal', () => import('./components/SelfOrder/CustomerSelfOrderModal').then((m) => ({ default: m.CustomerSelfOrderModal })));
const TableManagementView = lazyWithVersionRecovery('tables', () => import('./components/Tables/TableManagementView').then((m) => ({ default: m.TableManagementView })));
const SelfOrderLandingPage = lazyWithVersionRecovery('self-order', () => import('./components/SelfOrder/SelfOrderLandingPage').then((m) => ({ default: m.SelfOrderLandingPage })));
const ShiftMonitorView = lazyWithVersionRecovery('shift', () => import('./components/Shift/ShiftMonitorView').then((m) => ({ default: m.ShiftMonitorView })));
const AttendanceView = lazyWithVersionRecovery('attendance', () => import('./components/Attendance/AttendanceView').then((m) => ({ default: m.AttendanceView })));
const InventoryHppView = lazyWithVersionRecovery('inventory', () => import('./components/Inventory/InventoryHppView').then((m) => ({ default: m.InventoryHppView })));
const AnalyticsExportView = lazyWithVersionRecovery('analytics', () => import('./components/Analytics/AnalyticsExportView').then((m) => ({ default: m.AnalyticsExportView })));
const AccountingJournalView = lazyWithVersionRecovery('accounting', () => import('./components/Accounting/AccountingJournalView').then((m) => ({ default: m.AccountingJournalView })));
const SettingsView = lazyWithVersionRecovery('settings', () => import('./components/Settings/SettingsView').then((m) => ({ default: m.SettingsView })));
const SuperOwnerDashboardView = lazyWithVersionRecovery('owner', () => import('./components/Analytics/SuperOwnerDashboardView').then((m) => ({ default: m.SuperOwnerDashboardView })));
const BlueprintArchitectureView = lazyWithVersionRecovery('blueprint', () => import('./components/Owner/BlueprintArchitectureView').then((m) => ({ default: m.BlueprintArchitectureView })));

const TERMINAL_SESSION_KEY = 'omnipos_terminal_session_v2';
const TERMINAL_BRANCH_KEY = 'omnipos_terminal_branch';
const TERMINAL_MODE_KEY = 'omnipos_terminal_mode';
const condimentCloudSaveTimers = new Map<string, number>();

const getDevicePrinterConfig = (): PrinterConfig => (
  cloudReadiness.supabase ? getTerminalPrinterConfig() : DBStorage.getPrinterConfig()
);

const saveDevicePrinterConfig = (config: PrinterConfig): void => {
  if (cloudReadiness.supabase) saveTerminalPrinterConfig(config);
  else DBStorage.savePrinterConfig(config);
};

// Server hanya menerima id order berupa UUID cloud. Order yang masih memakai id
// lokal (mis. `ord-123456`) belum pernah sampai ke database, sehingga PATCH
// status ke cloud pasti ditolak 400. Guard ini memisahkan keduanya.
const CLOUD_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isCloudUuid = (id?: string | null): boolean => CLOUD_UUID_PATTERN.test(String(id || ''));
const isCloudOrderId = (id: string): boolean => isCloudUuid(id);

const toIncomingEntry = (order: Order): IncomingOrderEntry => {
  const merchant = resolveOrderMerchantChannel(order);
  return {
    id: order.id,
    branchId: order.branchId,
    orderNumber: order.orderNumber,
    tableNumber: order.tableNumber,
    customerName: order.customerName,
    itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
    itemSummary: order.items.map((item) => `${item.quantity}× ${item.menuName}`).join(', '),
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    channelLabel: merchant ? ONLINE_MERCHANT_META[merchant].fullLabel : 'Self-order',
  };
};


const getPaidOrdersForShift = (orders: Order[], shiftId: string): Order[] =>
  orders.filter((order) => order.paidShiftId === shiftId && order.paymentStatus === 'PAID' && order.status !== 'CANCELLED');

const buildZReportData = (shift: Shift, orders: Order[]): ZReportData => {
  const paidOrders = getPaidOrdersForShift(orders, shift.id);
  const hasLoadedOrders = paidOrders.length > 0;
  const sum = (predicate: (order: Order) => boolean, value: (order: Order) => number) =>
    paidOrders.filter(predicate).reduce((total, order) => total + value(order), 0);
  const cashSales = hasLoadedOrders ? sum(() => true, (order) => paidByMethod(order, 'CASH')) : shift.cashSales;
  const qrisSales = hasLoadedOrders ? sum(() => true, (order) => paidByMethod(order, 'QRIS')) : 0;
  const debitSales = hasLoadedOrders ? sum(() => true, (order) => paidByMethod(order, 'DEBIT')) : 0;
  const merchantBreakdown = hasLoadedOrders
    ? {
        GRABFOOD: sum((order) => resolveOrderMerchantChannel(order) === 'GRABFOOD', (order) => order.total),
        SHOPEEFOOD: sum((order) => resolveOrderMerchantChannel(order) === 'SHOPEEFOOD', (order) => order.total),
        GOFOOD: sum((order) => resolveOrderMerchantChannel(order) === 'GOFOOD', (order) => order.total),
      }
    : (shift.merchantBreakdown || { GRABFOOD: 0, SHOPEEFOOD: 0, GOFOOD: 0 });
  const merchantSales = hasLoadedOrders
    ? sum((order) => isOnlineMerchantOrder(order), (order) => order.total)
    : (shift.merchantOmset || 0);
  const posOmset = hasLoadedOrders
    ? sum((order) => !isOnlineMerchantOrder(order), (order) => order.total)
    : (shift.posOmset ?? (shift.grossOmset - (shift.merchantOmset || 0)));
  const grossOmset = hasLoadedOrders ? paidOrders.reduce((total, order) => total + order.total, 0) : shift.grossOmset;
  const expectedCash = shift.expectedCash ?? (shift.initialCash + cashSales + shift.totalIncome - shift.totalExpense);
  const actualCash = shift.actualCash ?? expectedCash;
  // Order yang dibatalkan (void) diatribusikan ke shift saat void disetujui
  // (completedShiftId), sama seperti order yang selesai — konsisten dengan
  // aturan riwayat shift, bukan shift saat order pertama kali dibuat.
  const voidOrders = orders.filter((order) => order.status === 'CANCELLED' && order.completedShiftId === shift.id);

  return {
    shift: {
      ...shift,
      grossOmset,
      posOmset,
      cashSales,
      nonCashSales: hasLoadedOrders ? qrisSales + debitSales : shift.nonCashSales,
      merchantOmset: merchantSales,
      merchantBreakdown,
    },
    posOmset,
    qrisSales,
    debitSales,
    merchantSales,
    merchantBreakdown,
    totalDiscount: hasLoadedOrders ? paidOrders.filter((o) => !isOnlineMerchantOrder(o)).reduce((total, order) => total + (order.discount || 0), 0) : 0,
    totalTax: hasLoadedOrders ? paidOrders.filter((o) => !isOnlineMerchantOrder(o)).reduce((total, order) => total + (order.tax || 0), 0) : 0,
    expectedCash,
    actualCash,
    varianceAmount: shift.varianceAmount ?? actualCash - expectedCash,
    voidCount: voidOrders.length,
    voidAmount: voidOrders.reduce((total, order) => total + (order.total || 0), 0),
  };
};

const normalizeConfiguredTableNumber = (value: string) =>
  String(value || '').trim().replace(/^0+(?=\d)/, '');

const parseConfiguredTableNumbers = (value?: string): string[] => {
  const seen = new Set<string>();
  return String(value || '')
    .split(',')
    .map(normalizeConfiguredTableNumber)
    .filter((number) => {
      if (!number || seen.has(number)) return false;
      seen.add(number);
      return true;
    })
    .sort((a, b) => a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' }));
};

const createInactiveShift = (branchId?: string): Shift => ({
  id: 'shift-not-opened',
  staffId: '',
  staffName: 'Belum ada petugas',
  staffRole: 'KASIR',
  startTime: new Date(0).toISOString(),
  initialCash: 0,
  grossOmset: 0,
  cashSales: 0,
  nonCashSales: 0,
  totalExpense: 0,
  totalIncome: 0,
  status: 'CLOSED',
  branchId,
});

interface SyncHealth {
  connectionState: RealtimeConnectionState;
  lastSuccessfulSync: number | null;
  lastRealtimeEvent: number | null;
}

// Penyimpanan browser hanya dipakai untuk mode demo tanpa Supabase. Saat cloud
// aktif, jangan membuat atau memigrasikan salinan data operasional lokal karena
// salinan itu mudah disalahartikan sebagai sumber sinkronisasi lintas perangkat.
// demoModeAllowed menahan penyemaian ini pada build PRODUKSI yang kehilangan
// konfigurasi Supabase: build seperti itu ditolak di main.tsx, dan tidak boleh
// meninggalkan jejak data demo di penyimpanan browser kasir.
if (typeof window !== 'undefined' && !cloudReadiness.supabase && demoModeAllowed) {
  DBStorage.initDefaults();

  // One-time migration: normalize table numbers (strip old leading zeros: '01' → '1', '02' → '2')
  try {
    const storedTables = DBStorage.getTables();
    const needsMigration = storedTables.some((t) => /^0\d/.test(t.number));
    if (needsMigration) {
      const normalized = storedTables.map((t) => ({
        ...t,
        number: t.number.replace(/^0+(\d)/, '$1'),
      }));
      DBStorage.setTables(normalized);
    }
  } catch (_) {
    // ignore migration errors
  }
}

const RouteFallback = () => (
  <div className="flex-1 overflow-hidden bg-[#f5f5f4] p-4 sm:p-5" aria-busy="true" aria-label="Memuat modul">
    <span className="sr-only">Memuat modul…</span>
    <div className="mb-5 flex items-end justify-between gap-3">
      <div className="w-full max-w-md space-y-2">
        <div className="h-2.5 w-24 animate-pulse rounded-full bg-slate-200" />
        <div className="h-7 w-56 max-w-[70%] animate-pulse rounded-lg bg-slate-200" />
        <div className="h-3 w-80 max-w-full animate-pulse rounded-full bg-slate-100" />
      </div>
      <div className="hidden shrink-0 gap-2 sm:flex">
        <div className="h-10 w-24 animate-pulse rounded-xl bg-white ring-1 ring-slate-200" />
        <div className="h-10 w-32 animate-pulse rounded-xl bg-slate-200" />
      </div>
    </div>
    <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map((item) => (
        <div
          key={item}
          className={`min-h-[130px] animate-pulse rounded-2xl border border-slate-200 ${item === 0 ? 'bg-emerald-900/10' : 'bg-white'}`}
        />
      ))}
    </div>
    <div className="grid gap-4 lg:grid-cols-[1fr_1.3fr]">
      <div className="min-h-[260px] animate-pulse rounded-2xl border border-slate-200 bg-white" />
      <div className="min-h-[260px] animate-pulse rounded-2xl border border-slate-200 bg-white" />
    </div>
  </div>
);

const canAccessTab = (rule: AccessControlRule | undefined, tab: string): boolean => {
  if (!rule) return false;
  if (tab === 'pos') return rule.canAccessPOS;
  if (tab === 'kds') return rule.canAccessKDS;
  if (tab === 'shift') return rule.canAccessShift;
  if (tab === 'inventory') return rule.canAccessInventory;
  if (tab === 'analytics' || tab === 'superowner') return rule.canAccessAnalytics;
  if (tab === 'accounting') return rule.canAccessAnalytics;
  // Absensi adalah layanan-mandiri: SETIAP staf wajib bisa melakukannya.
  // Sebelumnya diwarisi dari canAccessSettings -- izin paling istimewa --
  // sehingga KASIR, KITCHEN, dan MANAGER (justru peran yang harus absen)
  // terkunci total, sementara OWNER yang lolos malah ditolak server. Hanya
  // penolakan eksplisit dari matriks akses yang boleh menutup akses.
  if (tab === 'attendance') return rule.canAccessAttendance !== false;
  // 'payroll' sempat tertinggal di sini: sidebar menampilkan menunya lewat
  // aturan canAccessSettings, tapi fungsi ini menjatuhkannya ke false, jadi
  // menunya terlihat namun selalu ditolak saat diklik.
  if (['settings', 'blueprint', 'tables', 'selforder', 'payroll'].includes(tab)) return rule.canAccessSettings;
  return false;
};

const getDefaultAccessDestination = (rule: AccessControlRule, role?: string): { portal: 'KASIR' | 'OWNER'; tab: string } => {
  // Role KITCHEN mendarat di KDS (halaman kerjanya), bukan kasir — walau ada sisa
  // izin POS dari permissions per-staf. Halaman awal harus mengikuti fungsi role.
  if (role === 'KITCHEN' && rule.canAccessKDS) return { portal: 'KASIR', tab: 'kds' };
  if (rule.canAccessAnalytics) return { portal: 'OWNER', tab: 'superowner' };
  if (rule.canAccessSettings) return { portal: 'OWNER', tab: 'settings' };
  if (rule.canAccessPOS) return { portal: 'KASIR', tab: 'pos' };
  if (rule.canAccessKDS) return { portal: 'KASIR', tab: 'kds' };
  if (rule.canAccessShift) return { portal: 'KASIR', tab: 'shift' };
  if (rule.canAccessInventory) return { portal: 'KASIR', tab: 'inventory' };
  return { portal: 'KASIR', tab: '' };
};

/** Teks suara robot: "Pesanan masuk. Meja 5." / "Pesanan GrabFood masuk." */
const buildCustomerOrderAnnouncement = (orders: Order[]): string => {
  const parts: string[] = [];
  const tables = [...new Set(orders
    .filter((order) => !resolveOrderMerchantChannel(order) && order.tableNumber)
    .map((order) => String(order.tableNumber)))];
  if (tables.length) parts.push(`Pesanan masuk. ${tables.map((t) => `Meja ${t}`).join('. ')}.`);
  const merchants = [...new Set(orders
    .map((order) => resolveOrderMerchantChannel(order))
    .filter(Boolean))] as Array<keyof typeof ONLINE_MERCHANT_META>;
  merchants.forEach((m) => parts.push(`Pesanan ${ONLINE_MERCHANT_META[m].shortLabel} masuk.`));
  if (!parts.length) parts.push('Pesanan pelanggan masuk.');
  return parts.join(' ');
};

/**
 * Browser memblokir suara sampai layar disentuh. Selama terblokir, tampilkan
 * tombol mencolok supaya kasir tahu notifikasi pesanan BELUM akan berbunyi.
 * Pesanan yang masuk selama terblokir diumumkan begitu tombol ditekan.
 */
const AudioUnlockPill: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  const [ready, setReady] = React.useState(isAudioReady());
  React.useEffect(() => subscribeAudioReady(setReady), []);
  if (!enabled || ready) return null;
  return (
    <button
      type="button"
      onClick={() => { unlockAudioNow(); playSelfOrderAlertSound('Customer Order', false); }}
      className="fixed bottom-24 left-1/2 z-[80] flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-2xl border border-amber-300 bg-white/95 px-4 py-2.5 text-[12px] font-extrabold text-amber-900 shadow-[0_12px_32px_rgba(245,158,11,.22)] backdrop-blur animate-fadeIn"
    >
      <span aria-hidden="true">🔔</span> Ketuk untuk mengaktifkan suara notifikasi pesanan
    </button>
  );
};

export default function App() {
  const requestedSelfOrderBranchId = typeof window !== 'undefined'
    ? normalizeBranchId(new URLSearchParams(window.location.search).get('branch'))
    : null;
  const requestedSelfOrderTenantId = typeof window !== 'undefined'
    ? normalizeBranchId(new URLSearchParams(window.location.search).get('tenant'))
    : null;
  const requestedSelfOrderRouteCode = typeof window !== 'undefined'
    ? window.location.pathname.match(/^\/(?:order|menu|pesan)\/(\d{2,4})\/?$/)?.[1] || null
    : null;
  const isSelfOrderUrlParam = typeof window !== 'undefined' && (
    window.location.search.includes('selforder') ||
    window.location.search.includes('table=') ||
    window.location.pathname.startsWith('/order/') ||
    window.location.pathname.startsWith('/menu/') ||
    window.location.pathname.startsWith('/pesan/') ||
    window.location.pathname.startsWith('/self-order') ||
    Boolean(requestedSelfOrderRouteCode) ||
    window.location.hash.includes('self-order') ||
    window.location.hash.includes('order')
  );

  useEffect(() => {
    document.title = isSelfOrderUrlParam ? 'Pesan di Bakso Ujo' : 'Bakso Ujo POS';
  }, [isSelfOrderUrlParam]);

  // 1. Navigation State & System Portals ('KASIR' | 'OWNER')
  const [systemPortal, setSystemPortal] = useState<'KASIR' | 'OWNER'>(() => {
    const saved = sessionStorage.getItem('omnipos_portal');
    return saved === 'OWNER' ? 'OWNER' : 'KASIR';
  });
  const [activeTab, setActiveTab] = useState<string>(() => {
    return sessionStorage.getItem('omnipos_tab') || 'pos';
  });
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Explicit Portal Switcher (Kasir Terminal vs Owner Portal)
  const handleSwitchPortal = (targetPortal: 'KASIR' | 'OWNER') => {
    const baseRule = DBStorage.getAccessControl().find((item) => item.role === activeUser.role);
    const rule = baseRule ? { ...baseRule, ...(activeUser.permissions || {}) } : undefined;
    if (targetPortal === 'OWNER') {
      if (!rule || (!rule.canAccessAnalytics && !rule.canAccessSettings)) {
        showPushToast('Akses Ditolak', 'PIN aktif tidak memiliki izin menuju Portal Owner.');
        setIsPinModalOpen(true);
        return;
      }
      setSystemPortal('OWNER');
      setActiveTab(rule.canAccessAnalytics ? 'superowner' : 'settings');
      showPushToast('Portal Manajemen Aktif', `Akses mengikuti kontrol role ${activeUser.role}.`);
    } else {
      setSystemPortal('KASIR');
      setActiveTab('pos');
      showPushToast('Terminal POS Kasir', 'Kembali ke Sistem Operasional Kasir POS.');
    }
  };

  // Tab change with system portal awareness
  const handleTabChange = (targetTab: string) => {
    const cashierTabs = ['pos', 'kds', 'shift', 'inventory'];
    const ownerTabs = ['superowner', 'blueprint', 'analytics', 'accounting', 'inventory', 'tables', 'attendance', 'payroll', 'selforder', 'settings'];
    const baseRule = DBStorage.getAccessControl().find((item) => item.role === activeUser.role);
    const rule = baseRule ? { ...baseRule, ...(activeUser.permissions || {}) } : undefined;

    if (!canAccessTab(rule, targetTab)) {
      showPushToast('Akses Ditolak', `Role ${activeUser.role} tidak memiliki izin untuk modul ini.`);
      return;
    }

    if (ownerTabs.includes(targetTab) && targetTab !== 'inventory') {
      setSystemPortal('OWNER');
      if (targetTab === 'attendance' && ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)) {
        setPayrollHubTab('ATTENDANCE');
        setActiveTab('payroll');
      } else {
        setActiveTab(targetTab);
      }
    } else if (cashierTabs.includes(targetTab)) {
      if (systemPortal === 'OWNER' && targetTab !== 'inventory') {
        setSystemPortal('KASIR');
      }
      setActiveTab(targetTab);
    } else {
      setActiveTab(targetTab);
    }
  };

  // 2. System Data State
  const [payrollHubTab, setPayrollHubTab] = useState<'PAYROLL' | 'ATTENDANCE' | 'STAFF_SETTINGS' | 'SCHEDULE' | 'LEAVE' | 'DISCIPLINE'>('PAYROLL');
  const [activeUser, setActiveUser] = useState<UserAccount>(() => DBStorage.getActiveUser());
  const [isTerminalUnlocked, setIsTerminalUnlocked] = useState<boolean>(
    () => sessionStorage.getItem(TERMINAL_SESSION_KEY) === 'unlocked'
  );
  const [isPinModalOpen, setIsPinModalOpen] = useState<boolean>(
    () => sessionStorage.getItem(TERMINAL_SESSION_KEY) !== 'unlocked'
  );
  const [isSessionValidated, setIsSessionValidated] = useState<boolean>(() => !cloudReadiness.supabase);
  const [isAttendanceMode, setIsAttendanceMode] = useState<boolean>(
    () => sessionStorage.getItem(TERMINAL_MODE_KEY) === 'ATTENDANCE',
  );
  const isAttendanceTerminal = isAttendanceMode || (typeof window !== 'undefined' && (
    window.location.pathname === '/attendance' ||
    new URLSearchParams(window.location.search).get('mode') === 'attendance'
  ));

  const clearTerminalSessionState = () => {
    sessionStorage.removeItem(TERMINAL_SESSION_KEY);
    sessionStorage.removeItem(TERMINAL_BRANCH_KEY);
    sessionStorage.removeItem(TERMINAL_MODE_KEY);
    setIsTerminalUnlocked(false);
    setIsPinModalOpen(true);
    setIsAttendanceMode(false);
    setSystemPortal('KASIR');
    setActiveTab('pos');
  };

  const logoutTerminal = async () => {
    clearTerminalSessionState();
    // HP bersama: penerima notifikasi latar belakang tidak boleh terus
    // menampilkan pengajuan untuk akun yang sudah logout.
    await disableNativeInbox();
    if (cloudReadiness.supabase) {
      try {
        await cloudSignOut();
      } catch {
        // Ignore sign-out failures so the terminal can still lock locally.
      }
    }
  };

  const [branches, setBranches] = useState<Branch[]>(() => DBStorage.getBranches());
  const [currentBranch, setCurrentBranch] = useState<Branch>(() => {
    const list = DBStorage.getBranches();
    const requestedBranchId = typeof window !== 'undefined'
      ? normalizeBranchId(new URLSearchParams(window.location.search).get('branch'))
      : null;
    const sessionBranchId = typeof window !== 'undefined' ? normalizeBranchId(sessionStorage.getItem(TERMINAL_BRANCH_KEY)) : null;
    return list.find((branch) => branch.id === (requestedBranchId || sessionBranchId)) || list[0] || INITIAL_BRANCHES[0];
  });
  const branchRuntimeGuardRef = useRef(new BranchRuntimeGuard());
  // Kursor sinkron order HARUS hidup lebih lama daripada effect-nya. activeTab
  // ada di dependency array effect sinkron, sehingga setiap kasir pindah tab
  // (POS -> KDS -> Shift -> Inventory) effect di-mount ulang. Bila kursor ikut
  // ter-reset, sinkron berikutnya jatuh ke full refetch ~300KB. Berpindah tab
  // puluhan kali sehari x beberapa terminal = ratusan MB egress per hari.
  const orderCursorRef = useRef<{ branchId: string; cursor: string }>({ branchId: '', cursor: '' });
  // Pintu untuk memicu sinkron inkremental dari luar effect. Dipakai saat kasir
  // berpindah tab: langganan realtime sengaja TIDAK dibangun ulang lagi, tetapi
  // datanya tetap harus terasa segar begitu layar berganti.
  const syncOrdersRef = useRef<null | (() => void)>(null);
  // CACHE LAPORAN OWNER. Setiap ganti filter sebelumnya menarik ulang seluruh
  // order beserta itemnya -- sekitar 1,7 MB untuk satu bulan. Periode yang sudah
  // BERAKHIR bersifat tetap, jadi cukup diambil sekali per sesi; periode yang
  // masih mencakup hari ini diberi umur pendek karena datanya terus bertambah.
  const ownerReportCacheRef = useRef(new Map<string, { at: number; snapshots: Array<{
    branchId: string; orders: Order[]; expenses: ExpenseIncomeRecord[]; shifts: Shift[];
  }> }>());

  const [branchOperationalConfig, setBranchOperationalConfig] = useState<BranchOperationalConfig>(
    () => defaultBranchOperationalConfig(currentBranch.id),
  );
  const [isSelfOrderSystemEnabled, setIsSelfOrderSystemEnabled] = useState<boolean>(() => DBStorage.getProfile().isSelfOrderEnabled !== false);
  const [selfOrderCatalogState, setSelfOrderCatalogState] = useState<{ loading: boolean; error: string | null; invalidLink?: boolean }>({ loading: isSelfOrderUrlParam && cloudReadiness.supabase, error: null });
  const [selfOrderCatalogAttempt, setSelfOrderCatalogAttempt] = useState(0);
  const [publicSelfOrderShiftActive, setPublicSelfOrderShiftActive] = useState(false);

  useEffect(() => {
    // Switch outlet = new runtime epoch. Any late response captured by the
    // previous epoch is ignored by branch-scoped effects below.
    branchRuntimeGuardRef.current.begin(currentBranch.id);
  }, [currentBranch.id]);


  useEffect(() => {
    if (!import.meta.env.DEV || typeof window === 'undefined') return;
    const devWindow = window as typeof window & {
      __POS_BRANCH_RUNTIME__?: { getDiagnostic: () => ReturnType<BranchRuntimeGuard['diagnostic']> };
    };
    devWindow.__POS_BRANCH_RUNTIME__ = {
      getDiagnostic: () => branchRuntimeGuardRef.current.diagnostic(),
    };
    return () => {
      delete devWindow.__POS_BRANCH_RUNTIME__;
    };
  }, []);

  useEffect(() => {
    if (!isSelfOrderUrlParam || !cloudReadiness.supabase) return;
    if (!requestedSelfOrderBranchId && !requestedSelfOrderRouteCode) {
      setSelfOrderCatalogState({ loading: false, error: 'Link QR tidak memiliki tujuan cabang yang valid.', invalidLink: true });
      return;
    }
    let active = true;
    let refreshing = false;
    let lastLoadedAt = 0;
    setSelfOrderCatalogState({ loading: true, error: null });
    const refreshPublicCatalog = () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      void getPublicCatalogContext(requestedSelfOrderBranchId || undefined, requestedSelfOrderTenantId || undefined, requestedSelfOrderRouteCode || undefined)
        .then((context) => {
        if (!active) return;
        setCurrentBranch((branch) => ({ ...branch, ...context.branch }));
        setMenuItems(context.menuItems);
        setTables(context.tables);
        setCondimentGroups(context.condimentGroups);
        setBranchOperationalConfig(context.operationalConfig || defaultBranchOperationalConfig(context.branch.id));
        setIsSelfOrderSystemEnabled(context.operationalConfig?.selfOrderEnabled !== false);
        setPublicSelfOrderShiftActive(context.isShiftActive === true);
        if (context.profile) setProfile((current) => ({ ...current, ...context.profile }));
        lastLoadedAt = Date.now();
        setSelfOrderCatalogState({ loading: false, error: null });
      })
      .catch((error) => {
        if (!active) return;
        // Penyegaran latar yang gagal tidak boleh mengganti layar status pesanan tamu.
        if (lastLoadedAt) return;
        const invalidLink = [400, 404].includes(Number(error?.status));
        setSelfOrderCatalogState({
          loading: false,
          invalidLink,
          error: invalidLink && error instanceof Error ? error.message : 'Periksa internet HP kamu, lalu coba lagi. Pesanan yang sudah terkirim tetap aman.',
        });
      })
      .finally(() => { refreshing = false; });
    };
    refreshPublicCatalog();

    // Profil, gambar, condiment, dan susunan menu adalah snapshot berat. Muat
    // ulang hanya ketika pelanggan kembali ke tab setelah snapshot berumur
    // lebih dari lima menit; status cepat ditangani effect ringkas di bawah.
    const refreshCatalogWhenStale = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoadedAt >= 300_000) {
        refreshPublicCatalog();
      }
    };
    window.addEventListener('focus', refreshCatalogWhenStale);
    document.addEventListener('visibilitychange', refreshCatalogWhenStale);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshCatalogWhenStale);
      document.removeEventListener('visibilitychange', refreshCatalogWhenStale);
    };
  }, [isSelfOrderUrlParam, requestedSelfOrderBranchId, requestedSelfOrderTenantId, requestedSelfOrderRouteCode, selfOrderCatalogAttempt]);

  useEffect(() => {
    if (!isSelfOrderUrlParam || !cloudReadiness.supabase) return;
    if (!requestedSelfOrderBranchId && !requestedSelfOrderRouteCode) return;
    let active = true;
    let refreshing = false;

    const refreshPublicStatus = () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      void getPublicSelfOrderStatus(requestedSelfOrderBranchId || undefined, requestedSelfOrderRouteCode || undefined)
        .then((status) => {
          if (!active) return;
          const availableIds = new Set(status.availableMenuIds || []);
          setTables(status.tables);
          setPublicSelfOrderShiftActive(status.isShiftActive === true);
          setCondimentGroups((groups) => applyUnavailableOptions(groups, status.unavailableOptionIds));
          setMenuItems((items) => items.map((item) => ({ ...item, isAvailable: availableIds.has(item.id) })));
        })
        .catch(() => undefined)
        .finally(() => { refreshing = false; });
    };

    // Halaman QR dapat dibuka banyak pelanggan sekaligus. Snapshot ini membaca
    // meja, shift, menu, dan resep; polling per menit menghasilkan ribuan query
    // dan log PostgREST tanpa menambah jaminan transaksi. Lima menit cukup untuk
    // indikator pasif, sementara klaim meja dan stok tetap divalidasi atomik pada
    // POST order sehingga tidak bergantung pada snapshot browser.
    refreshPublicStatus();
    const timer = window.setInterval(refreshPublicStatus, 12_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshPublicStatus();
    };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [isSelfOrderUrlParam, requestedSelfOrderBranchId, requestedSelfOrderRouteCode]);

  const handleAddBranch = (newBranch: Branch) => {
    if (!cloudReadiness.supabase) {
      const updated = DBStorage.saveBranch(newBranch);
      setBranches(updated);
      showPushToast('Outlet Baru Ditambahkan', `Cabang ${newBranch.name} berhasil didaftarkan.`);
      return;
    }
    void createCloudBranch(newBranch)
      .then(async (created) => {
        const cloudBranches = await listCloudBranches();
        setBranches(cloudBranches);
        setCurrentBranch(created);
        showPushToast('Outlet Baru Ditambahkan', `Cabang ${created.name} berhasil didaftarkan ke cloud.`);
      })
      .catch((error) => showPushToast('Outlet Gagal Dibuat', error instanceof Error ? error.message : 'Cabang gagal disimpan.'));
  };

  const [menuItems, setMenuItems] = useState<MenuItem[]>(() => cloudReadiness.supabase ? [] : DBStorage.getMenuItems());
  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>(() => cloudReadiness.supabase ? [] : DBStorage.getRawMaterials());
  const [orders, setOrders] = useState<Order[]>(() => cloudReadiness.supabase ? [] : DBStorage.getOrders());
  // Recipe-linked menu stock is a derived view of the inventory ledger balance
  // MINUS active UNPAID order reservations (automatically released upon PAID/CANCELLED).
  const effectiveMenuItems = useMemo(
    () => withEffectiveMenuStock(
      menuItems,
      rawMaterials,
      orders.filter((order) => !order.branchId || order.branchId === currentBranch.id),
    ),
    [menuItems, rawMaterials, orders, currentBranch.id],
  );
  const catalogLoadedBranchRef = useRef('');
  const catalogLoadingBranchRef = useRef('');
  const [tables, setTables] = useState<RestaurantTable[]>(() => cloudReadiness.supabase ? [] : DBStorage.getTables());
  const branchContextLoadedRef = useRef('');
  const branchContextLoadingRef = useRef('');
  const [condimentGroups, setCondimentGroups] = useState<CondimentGroup[]>(() => cloudReadiness.supabase ? [] : DBStorage.getCondimentGroups());
  const condimentLoadedBranchRef = useRef('');
  const condimentLoadingBranchRef = useRef('');
  const condimentGroupsRef = useRef(condimentGroups);
  useEffect(() => { condimentGroupsRef.current = condimentGroups; }, [condimentGroups]);
  const menuItemsRef = useRef(menuItems);
  useEffect(() => { menuItemsRef.current = menuItems; }, [menuItems]);
  const [ownerMonitorData, setOwnerMonitorData] = useState<{
    branchIds: string[];
    orders: Order[];
    tables: RestaurantTable[];
    rawMaterials: RawMaterial[];
  }>({ branchIds: [], orders: [], tables: [], rawMaterials: [] });
  const ownerReportRequestRef = useRef(0);
  const ownerMonitorRefreshRef = useRef<(() => void) | null>(null);
  const [currentShift, setCurrentShift] = useState<Shift>(() => cloudReadiness.supabase ? createInactiveShift(currentBranch.id) : DBStorage.getCurrentShift(currentBranch.id));
  const [isShiftStatusLoading, setIsShiftStatusLoading] = useState<boolean>(cloudReadiness.supabase);
  const [shiftHistory, setShiftHistory] = useState<Shift[]>(() => cloudReadiness.supabase ? [] : DBStorage.getShiftHistory());
  const [expenseRecords, setExpenseRecords] = useState<ExpenseIncomeRecord[]>(() => cloudReadiness.supabase ? [] : DBStorage.getExpenseRecords());
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>(() => DBStorage.getAttendanceRecords());
  const [profile, setProfile] = useState<RestaurantProfile>(() => DBStorage.getProfile());
  // Handler realtime hidup lebih lama dari render yang membangunnya. Simpan
  // profil terkini di ref agar perubahan suara/preferensi tidak membongkar
  // socket order lalu menyambungkannya lagi.
  const profileRef = useRef(profile);
  useEffect(() => { profileRef.current = profile; }, [profile]);
  // Kenyaringan chime mengikuti setelan cabang (bawaan 60%). Dulu penguat audio
  // dipaku 2.6 sehingga notifikasi memekakkan dan tidak bisa diatur kasir.
  useEffect(() => { setNotificationVolume(profile.soundVolume); }, [profile.soundVolume]);
  const [isAttendanceConfigReady, setIsAttendanceConfigReady] = useState<boolean>(() => !cloudReadiness.supabase);
  const [printerConfig, setPrinterConfig] = useState<PrinterConfig>(getDevicePrinterConfig);
  const printerConfigRef = useRef(printerConfig);
  useEffect(() => { printerConfigRef.current = printerConfig; }, [printerConfig]);

  // Web BLE kehilangan koneksi tiap halaman dimuat ulang. Saat startup, jaga
  // indikator koneksi tetap sinkron dan coba sambung ulang printer yang tersimpan
  // (best-effort, tanpa prompt karena perangkat sudah pernah diizinkan). Bersama
  // reconnect-on-foreground di bluetoothPrinter.ts, printer pulih otomatis setelah
  // reload maupun kembali dari aplikasi lain.
  useEffect(() => {
    const unsubscribe = BluetoothPrinterService.subscribe((status) => {
      setPrinterConfig((current) => (current.isConnected === status.connected ? current : { ...current, isConnected: status.connected }));
    });
    const config = printerConfigRef.current;
    if (config?.deviceId || config?.bluetoothAddress) {
      void BluetoothPrinterService.reconnect(config).catch(() => undefined);
    }
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const handleToggleAutoPrintKitchen = useCallback(() => {
    setPrinterConfig((current) => {
      const next: PrinterConfig = { ...current, autoPrintKitchenOnNewOrder: !current.autoPrintKitchenOnNewOrder };
      saveDevicePrinterConfig(next);
      showPushToast(
        next.autoPrintKitchenOnNewOrder ? 'Auto Print Dinyalakan' : 'Auto Print Dimatikan',
        next.autoPrintKitchenOnNewOrder
          ? 'Tiket dapur akan otomatis tercetak saat order baru masuk.'
          : 'Order baru tidak akan dicetak otomatis lagi.'
      );
      return next;
    });
  }, []);
  const [staffAccounts, setStaffAccounts] = useState<UserAccount[]>(() => DBStorage.getStaff());
  const [accessControl, setAccessControl] = useState<AccessControlRule[]>(() => DBStorage.getAccessControl());
  const roleAccessRule = accessControl.find((rule) => rule.role === activeUser.role);
  const activeAccessRule = roleAccessRule
    ? { ...roleAccessRule, ...(activeUser.permissions || {}) }
    : undefined;

  useEffect(() => {
    sessionStorage.setItem('omnipos_portal', systemPortal);
    sessionStorage.setItem('omnipos_tab', activeTab);
  }, [systemPortal, activeTab]);

  useEffect(() => {
    // Saat startup, activeUser masih dapat berisi ID seed lokal (`usr-2`)
    // beberapa milidetik sebelum validateCloudSession memulihkan UUID Auth.
    // Jangan kirim ID legacy itu ke branch_members.user_id (uuid), karena
    // PostgREST akan menolaknya sebagai HTTP 400 / invalid input syntax.
    if (
      !cloudReadiness.supabase
      || !isSessionValidated
      || !isTerminalUnlocked
      || !isCloudUuid(currentBranch.id)
      || !isCloudUuid(activeUser.id)
    ) return;
    let cancelled = false;
    void (async () => {
      const { data: membership, error } = await getSupabase().from('branch_members')
        .select('role,permissions,is_active')
        .eq('user_id', activeUser.id)
        .eq('branch_id', currentBranch.id)
        .maybeSingle();
      if (cancelled) return;
      if (error) {
        showPushToast('Validasi Akses Cabang Tertunda', error.message);
        return;
      }
      if (!membership?.is_active) {
        showPushToast('Akses Cabang Ditolak', `Akun tidak memiliki membership aktif di ${currentBranch.name}.`);
        return;
      }
      sessionStorage.setItem(TERMINAL_BRANCH_KEY, currentBranch.id);
      setActiveUser((current) => ({
        ...current,
        role: membership.role as UserAccount['role'],
        permissions: membership.permissions || {},
      }));
    })();
    return () => { cancelled = true; };
  }, [isSessionValidated, isTerminalUnlocked, currentBranch.id, activeUser.id]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal) return;
    let cancelled = false;
    void listCloudBranches()
      .then((cloudBranches) => {
        if (!cancelled && cloudBranches.length) {
          setBranches(cloudBranches);
          setCurrentBranch((current) => cloudBranches.find((branch) =>
            branch.id === normalizeBranchId(current.id) || branch.code === current.code
          ) || current);
        }
      })
      .catch((error) => {
        if (!cancelled) showPushToast('Daftar Cabang Belum Tersinkron', error instanceof Error ? error.message : 'Cabang cloud gagal dibaca.');
      });
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, activeUser.id]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal) return;
    if (!['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)) return;
    if (!['settings', 'attendance', 'payroll', 'shift'].includes(activeTab)) return;
    let cancelled = false;
    let inFlight = false;
    let firstLoad = true;
    const loadStaff = (silent = false) => {
      if (inFlight) return;
      inFlight = true;
      void listCloudStaff()
      .then((staff) => {
        if (!cancelled) setStaffAccounts(staff);
      })
      .catch((error) => {
        if (!cancelled && !silent) showPushToast('Data Staff Belum Tersinkron', error instanceof Error ? error.message : 'Daftar staff cloud gagal dibaca.');
      })
      .finally(() => { inFlight = false; firstLoad = false; });
    };
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') loadStaff(!firstLoad); };
    loadStaff();
    const timer = window.setInterval(() => loadStaff(true), 180_000);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [isAttendanceTerminal, isTerminalUnlocked, activeUser.id, activeUser.role, activeTab]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || !currentBranch.id) return;
    if (!isAttendanceTerminal && !['attendance', 'payroll'].includes(activeTab)) return;
    let cancelled = false;
    let inFlight = false;
    let firstLoad = true;
    const loadAttendance = (silent = false) => {
      if (inFlight) return;
      inFlight = true;
      void listCloudAttendance(currentBranch.id)
      .then((records) => {
        if (!cancelled) setAttendanceRecords(records);
      })
      .catch((error) => {
        if (!cancelled && !silent) showPushToast('Riwayat Presensi Belum Tersinkron', error instanceof Error ? error.message : 'Riwayat cloud gagal dibaca.');
      })
      .finally(() => { inFlight = false; firstLoad = false; });
    };
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') loadAttendance(!firstLoad); };
    loadAttendance();
    const timer = isAttendanceTerminal ? null : window.setInterval(() => loadAttendance(true), 120_000);
    if (!isAttendanceTerminal) {
      window.addEventListener('focus', refreshWhenVisible);
      document.addEventListener('visibilitychange', refreshWhenVisible);
    }
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, activeUser.id, activeUser.role, activeTab]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || !isAttendanceTerminal || !currentBranch.id) return;
    let cancelled = false;
    setIsAttendanceConfigReady(false);
    void getCloudAttendanceConfig(currentBranch.id)
      .then((config) => {
        if (!cancelled) {
          setProfile((current) => ({ ...current, ...config }));
          setIsAttendanceConfigReady(true);
        }
      })
      .catch((error) => {
        if (!cancelled) showPushToast(
          'Konfigurasi Absensi Belum Siap',
          error instanceof Error ? error.message : 'Aturan GPS outlet gagal dimuat.',
        );
      });
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id]);

  const refreshCloudCatalog = async (branchId = currentBranch.id, branchName = currentBranch.name) => {
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const catalog = await listCloudCatalog(branchId);
    if (!branchRuntimeGuardRef.current.isCurrent(runtimeToken)) return;
    setMenuItems(catalog.menuItems);
    setRawMaterials(catalog.rawMaterials.map((material) => ({ ...material, branchName })));
    catalogLoadedBranchRef.current = branchId;
  };

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || !currentBranch.id || !['pos', 'kds', 'inventory', 'settings', 'selforder'].includes(activeTab)) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    const branchName = currentBranch.name;
    // Perpindahan tab dalam cabang yang sama tidak boleh mengunduh ulang seluruh
    // menu+bahan+resep. Broadcast cabang menjaga snapshot ini tetap mutakhir.
    if (catalogLoadedBranchRef.current === branchId || catalogLoadingBranchRef.current === branchId) return;
    catalogLoadingBranchRef.current = branchId;
    // Jangan tampilkan katalog cabang sebelumnya selama request cabang baru.
    setMenuItems([]);
    setRawMaterials([]);
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    void listCloudCatalog(branchId)
      .then((catalog) => {
        if (cancelled || !branchRuntimeGuardRef.current.isCurrent(runtimeToken)) return;
        setMenuItems(catalog.menuItems);
        setRawMaterials(catalog.rawMaterials.map((material) => ({ ...material, branchName })));
        catalogLoadedBranchRef.current = branchId;
      })
      .catch((error) => {
        if (!cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken)) showPushToast('Katalog Belum Tersinkron', error instanceof Error ? error.message : 'Master data cloud gagal dibaca.');
      })
      .finally(() => {
        if (catalogLoadingBranchRef.current === branchId) catalogLoadingBranchRef.current = '';
      });
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, activeTab]);

  useEffect(() => {
    // Dashboard owner adalah snapshot lintas cabang, bukan layar transaksi.
    // Ia tidak boleh membuka satu socket per cabang karena kebutuhan realtime
    // dibatasi hanya untuk alur order POS/KDS.
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || systemPortal !== 'OWNER' || activeTab !== 'superowner') return;
    if (!['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)) return;
    let cancelled = false;
    let running = false;
    // Cegah refetch beruntun: fokus jendela yang bolak-balik tidak boleh memicu
    // pembacaan ulang seluruh cabang (orders+tables+katalog) berkali-kali.
    let lastOwnerRefreshAt = 0;
    const loadOwnerOrders = (branchId: string) => {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      return listCloudOrdersForReport(branchId, start.toISOString(), end.toISOString(), true);
    };
    const refreshOwnerMonitor = async () => {
      if (running) return;
      running = true;
      lastOwnerRefreshAt = Date.now();
      try {
        const results = await Promise.allSettled(branches.map(async (branch) => {
          // Dashboard owner hanya butuh agregat: order tanpa item (summary) & bahan
          // baku saja (tanpa menu/resep). Jauh lebih hemat egress daripada fetch penuh.
          const [branchOrders, branchTables, branchRawMaterials] = await Promise.all([
            loadOwnerOrders(branch.id),
            listCloudTables(branch.id),
            listCloudRawMaterials(branch.id),
          ]);
          return {
            branchId: branch.id,
            orders: branchOrders,
            tables: branchTables,
            rawMaterials: branchRawMaterials.map((material) => ({ ...material, branchName: branch.name })),
          };
        }));
        const snapshots = results
          .filter((result): result is PromiseFulfilledResult<{ branchId: string; orders: Order[]; tables: RestaurantTable[]; rawMaterials: RawMaterial[] }> => result.status === 'fulfilled')
          .map((result) => result.value);
        if (snapshots.length === 0) throw new Error('Tidak ada cabang yang dapat dibaca oleh akun ini');
        if (!cancelled) setOwnerMonitorData({
          branchIds: snapshots.map((snapshot) => snapshot.branchId),
          orders: snapshots.flatMap((snapshot) => snapshot.orders),
          tables: snapshots.flatMap((snapshot) => snapshot.tables),
          rawMaterials: snapshots.flatMap((snapshot) => snapshot.rawMaterials),
        });
      } catch (error) {
        if (!cancelled) showPushToast('Monitoring Pusat Belum Lengkap', error instanceof Error ? error.message : 'Data lintas cabang gagal dimuat.');
      } finally {
        running = false;
      }
    };
    void refreshOwnerMonitor();
    const refreshOwnerManually = () => { void refreshOwnerMonitor(); };
    ownerMonitorRefreshRef.current = refreshOwnerManually;

    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      // Snapshot lintas cabang cukup diperbarui tiap 10 menit. Fokus jendela
      // mengikuti batas yang sama agar klik/pindah tab tidak membaca semua
      // order, meja, dan bahan dari setiap outlet berulang kali.
      if (Date.now() - lastOwnerRefreshAt < 600_000) return;
      void refreshOwnerMonitor();
    };
    const timer = window.setInterval(refreshWhenVisible, 600_000);
    window.addEventListener('focus', refreshWhenVisible);
    return () => {
      cancelled = true;
      if (ownerMonitorRefreshRef.current === refreshOwnerManually) ownerMonitorRefreshRef.current = null;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
    };
  }, [isAttendanceTerminal, isTerminalUnlocked, systemPortal, activeTab, activeUser.id, activeUser.role, branches]);

  type OwnerReportSnapshot = { branchId: string; orders: Order[]; expenses: ExpenseIncomeRecord[]; shifts: Shift[] };
  const applyOwnerReportSnapshots = useCallback((snapshots: OwnerReportSnapshot[]) => {
    setOwnerMonitorData((current) => ({
      ...current,
      branchIds: Array.from(new Set([...current.branchIds, ...snapshots.map((snapshot) => snapshot.branchId)])),
      orders: [
        ...current.orders.filter((order) => !snapshots.some((snapshot) => snapshot.branchId === order.branchId)),
        ...snapshots.flatMap((snapshot) => snapshot.orders),
      ],
    }));
    setExpenseRecords(snapshots.flatMap((snapshot) => snapshot.expenses));
    setShiftHistory(snapshots.flatMap((snapshot) => snapshot.shifts));
  }, []);

  const refreshOwnerReportRange = useCallback(async (from: string, to: string, targetBranchId = 'ALL', forceFresh = false) => {
    if (!cloudReadiness.supabase || systemPortal !== 'OWNER') return;
    const cacheKey = `${targetBranchId}|${from}|${to}`;
    // Periode yang seluruhnya sudah lewat tidak akan berubah lagi; yang menyentuh
    // hari ini masih tumbuh, jadi hanya ditahan 60 detik.
    const rangeEndsInPast = new Date(to).getTime() < new Date(new Date().toDateString()).getTime();
    const maxAgeMs = rangeEndsInPast ? Number.POSITIVE_INFINITY : 60_000;
    const cached = ownerReportCacheRef.current.get(cacheKey);
    if (!forceFresh && cached && Date.now() - cached.at < maxAgeMs) {
      applyOwnerReportSnapshots(cached.snapshots);
      return;
    }
    const requestId = ++ownerReportRequestRef.current;
    const allowedBranches = activeUser.branchIds?.length
      ? branches.filter((branch) => activeUser.branchIds?.includes(branch.id))
      : branches;
    const requestedBranches = targetBranchId === 'ALL'
      ? allowedBranches
      : allowedBranches.filter((branch) => branch.id === targetBranchId);
    if (requestedBranches.length === 0) {
      showPushToast('Cabang Tidak Dapat Dibaca', 'Akun ini tidak memiliki akses ke cabang laporan yang dipilih.');
      return;
    }
    const results = await Promise.allSettled(requestedBranches.map(async (branch) => {
      const [branchOrders, branchExpenses, branchShifts] = await Promise.all([
        listCloudOrdersForReport(branch.id, from, to),
        listCloudExpenseRecords(branch.id, undefined, from, to),
        listCloudShiftHistory(branch.id, from, to),
      ]);
      return { branchId: branch.id, orders: branchOrders, expenses: branchExpenses, shifts: branchShifts };
    }));
    if (requestId !== ownerReportRequestRef.current) return;
    const snapshots = results
      .filter((result): result is PromiseFulfilledResult<{
        branchId: string;
        orders: Order[];
        expenses: ExpenseIncomeRecord[];
        shifts: Shift[];
      }> => result.status === 'fulfilled')
      .map((result) => result.value);
    if (snapshots.length === 0) {
      showPushToast('Laporan Belum Termuat', 'Data periode terpilih gagal dibaca dari seluruh cabang.');
      return;
    }
    ownerReportCacheRef.current.set(cacheKey, { at: Date.now(), snapshots });
    applyOwnerReportSnapshots(snapshots);
  }, [activeUser.branchIds, branches, systemPortal]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || !currentBranch.id || !['pos', 'kds', 'tables', 'settings', 'selforder'].includes(activeTab)) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    if (branchContextLoadedRef.current === branchId || branchContextLoadingRef.current === branchId) return;
    branchContextLoadingRef.current = branchId;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isCurrent = () => !cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    const mergeCloudTables = (cloudTables: RestaurantTable[]) => {
      if (!isCurrent()) return;
      setTables((existing) => [...existing.filter((table) => table.branchId !== branchId), ...cloudTables]);
    };
    void Promise.all([
      listCloudTables(branchId),
      getCloudBranchOperationalConfig(branchId),
      getCloudTenantBrand(),
    ]).then(([cloudTables, config, tenantBrand]) => {
      if (!isCurrent()) return;
      mergeCloudTables(cloudTables);
      setBranchOperationalConfig(config);
      setIsSelfOrderSystemEnabled(config.selfOrderEnabled);
      setProfile({ ...DBStorage.getProfile(), ...tenantBrand, ...(config.profileOverrides || {}), isSelfOrderEnabled: config.selfOrderEnabled });
      branchContextLoadedRef.current = branchId;
    }).catch((error) => {
      if (isCurrent()) showPushToast('Konfigurasi Cabang Belum Tersinkron', error instanceof Error ? error.message : 'Meja dan self-order cabang gagal dibaca.');
    }).finally(() => {
      if (branchContextLoadingRef.current === branchId) branchContextLoadingRef.current = '';
    });
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, activeTab]);

  // Hanya alur order POS/KDS yang berhak membuka WebSocket. Shift, master
  // operasional, dashboard owner, dan laporan memakai snapshot/focus/manual
  // refresh supaya tidak menghabiskan connection, broadcast, dan log quota.
  // Boolean turunan juga mencegah reconnect ketika berpindah POS <-> KDS.
  const needsLiveOrders = !isAttendanceTerminal && systemPortal === 'KASIR' && ['pos', 'kds'].includes(activeTab);

  // ── Pesanan pelanggan masuk (self-order HP & merchant online) ─────────────
  // Daftar untuk lonceng "Pesanan masuk" kasir. Diisi oleh deteksi pesanan di
  // POS/KDS maupun oleh pemantau ringan di bawah saat kasir berada di tab lain.
  const [incomingOrders, setIncomingOrders] = useState<IncomingOrderEntry[]>([]);
  const [incomingFlash, setIncomingFlash] = useState<IncomingOrderEntry | null>(null);
  const incomingFlashTimerRef = useRef<number | null>(null);
  const incomingReminderCountRef = useRef(0);
  const registerIncomingOrdersRef = useRef<(list: Order[]) => void>(() => undefined);
  registerIncomingOrdersRef.current = (list: Order[]) => {
    const entries = list.filter((order) => order.status === 'NEW' && !order.isAccepted).map(toIncomingEntry);
    if (!entries.length) return;
    setIncomingOrders((current) => {
      const map = new Map(current.map((entry) => [entry.id, entry] as [string, IncomingOrderEntry]));
      entries.forEach((entry) => map.set(entry.id, entry));
      return [...map.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 30);
    });
    // Popup tetap tampil sampai pesanan diterima.
    setIncomingFlash(entries[0]);
    if (incomingFlashTimerRef.current) window.clearTimeout(incomingFlashTimerRef.current);
    incomingReminderCountRef.current = 0;
    if (profileRef.current.soundNotificationsEnabled !== false && activeTabRef.current !== 'kds') {
      const first = entries[0];
      ringNativeOrderAlert(first.id, `Pesanan baru · ${first.channelLabel}`,
        `${first.tableNumber && first.tableNumber !== '-' ? `Meja ${first.tableNumber}` : first.channelLabel} · ${first.itemCount} item · ${first.orderNumber}`);
    }
  };
  // ── Deteksi pesanan pelanggan lintas-effect ────────────────────────────────
  // Tracker dipakai bersama oleh pemantau realtime POS/KDS DAN pemantau tab
  // lain. Efeknya: pindah tab (effect remount) tidak lagi mematikan notifikasi
  // & auto-cetak; order yang masuk saat muat awal tetap terdeteksi; dan respons
  // yang datang terlambat tidak memicu notifikasi/auto-cetak ganda.
  const incomingTrackerRef = useRef<IncomingOrderTracker>(createIncomingOrderTracker());
  useEffect(() => {
    const tracker = incomingTrackerRef.current;
    if (!isTerminalUnlocked) {
      tracker.knownQty.clear();
      tracker.notifiedQty.clear();
      tracker.seenItemIds.clear();
    }
    tracker.baselineAt = Date.now();
  }, [isTerminalUnlocked]);

  // Satu jalur notifikasi untuk semua pemantau (POS/KDS, tab Meja, Shift,
  // Pengaturan, dll.): lonceng+flash, alarm/suara, toast, dan auto-cetak dapur.
  const dispatchCustomerOrderAlertsRef = useRef<(orders: Order[], addedItemIds?: Map<string, Set<string>>) => void>(() => undefined);
  dispatchCustomerOrderAlertsRef.current = (orders, addedItemIds) => {
    if (!orders.length) return;
    registerIncomingOrdersRef.current(orders);
    const soundOn = profileRef.current.soundNotificationsEnabled !== false;
    if (soundOn && activeTabRef.current !== 'kds') {
      announceCustomerOrder(
        buildCustomerOrderAnnouncement(orders),
        profileRef.current.soundCustomerOrder,
        profileRef.current.voiceAnnouncementEnabled !== false,
      );
    }
    orders.forEach((order) => {
      const merchant = resolveOrderMerchantChannel(order);
      showPushToast(
        merchant ? `Order ${ONLINE_MERCHANT_META[merchant].fullLabel} Masuk` : 'Pesanan Self-order Masuk',
        merchant
          ? `${order.merchantOrderCode ? `#${order.merchantOrderCode} · ` : ''}${order.orderNumber} siap diproses dapur.`
          : `Meja ${order.tableNumber} — ${order.orderNumber} menerima item baru.`,
      );
    });
    // Auto-cetak tiket dapur HANYA pesanan pelanggan (self-order/merchant) dan
    // HANYA di terminal portal Kasir — termasuk saat kasir sedang di tab Meja/
    // Shift/Pengaturan. Order input kasir tidak ikut auto-cetak.
    const printer = printerConfigRef.current;
    if (systemPortalRef.current === 'KASIR' && printer.autoPrintKitchenOnNewOrder) {
      orders.forEach((order) => {
        void BluetoothPrinterService.printKitchenTicket(
          order, profileRef.current, printer, condimentGroupsRef.current, menuItemsRef.current,
          // Tambahan pelanggan: cetak item tambahannya saja, bukan tiket penuh lagi.
          addedItemIds?.get(order.id),
        ).then((result) => {
          if (!result.success) {
            showPushToast('Auto Print Gagal', `${formatOrderLabel(order)} — ${result.error || 'Periksa koneksi printer.'}`);
          }
        });
      });
    }
  };
  const incomingPending = incomingOrders.length;

  // Pengingat: selama ada pesanan yang belum DITERIMA, alarm diulang tiap 20
  // detik (maks. 30 kali ≈ 10 menit) dan popup dimunculkan lagi. Membuka pesanan
  // hanya menunda bunyinya semenit, karena pelanggan masih menunggu jawaban.
  const incomingOrdersRef = useRef(incomingOrders);
  incomingOrdersRef.current = incomingOrders;
  useEffect(() => {
    if (!incomingPending) { incomingReminderCountRef.current = 0; stopNativeOrderAlert(); return undefined; }
    const timer = window.setInterval(() => {
      if (incomingReminderCountRef.current >= 30) return;
      if (profileRef.current.soundNotificationsEnabled === false || activeTabRef.current === 'kds') return;
      const pending = incomingOrdersRef.current.filter((entry) => !((entry.snoozedUntil || 0) > Date.now()));
      const first = pending[pending.length - 1];
      if (!first) return;
      incomingReminderCountRef.current += 1;
      setIncomingFlash(first);
      const rang = ringNativeOrderAlert(first.id, `${pending.length} pesanan belum diterima`,
        `${first.tableNumber && first.tableNumber !== '-' ? `Meja ${first.tableNumber}` : first.channelLabel} · ${first.orderNumber}`);
      // Di APK alarm native sudah nyaring; di browser chime web diputar dua kali.
      try { playSelfOrderAlertSound(profileRef.current.soundCustomerOrder || 'Customer Order', !rang); } catch { /* audio terkunci */ }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [incomingPending]);

  // Daftar mengikuti database: yang sudah diterima/dimasak/dibayar dari perangkat
  // mana pun keluar, dan self-order yang belum diterima tetap muncul walaupun
  // layar kasir baru saja dimuat ulang. Lebih dari 3 jam dianggap kedaluwarsa.
  useEffect(() => {
    if (!isTerminalUnlocked) return;
    const fresh = (row: { createdAt: string; updatedAt?: string }) => new Date(row.updatedAt || row.createdAt).getTime() > Date.now() - 3 * 60 * 60 * 1000;
    const byId = new Map(orders.map((order) => [order.id, order] as [string, Order]));
    const listed = new Set(incomingOrders.map((entry) => entry.id));
    const kept = incomingOrders.flatMap((entry) => {
      const order = byId.get(entry.id);
      if (!fresh(entry) || (entry.branchId && entry.branchId !== currentBranch.id) || (order && isIncomingSettled(entry, order))) return [];
      return order?.updatedAt && entry.updatedAt && order.updatedAt > entry.updatedAt
        ? [{ ...toIncomingEntry(order), snoozedUntil: entry.snoozedUntil }]
        : [entry];
    });
    const missing = orders.filter((order) => !listed.has(order.id) && order.branchId === currentBranch.id
      && needsStaffAcceptance(order) && fresh(order)).map(toIncomingEntry);
    const next = [...kept, ...missing].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 30);
    // Hanya disimpan bila benar-benar berubah, supaya tidak memicu render berulang.
    if (next.length !== incomingOrders.length || next.some((entry, index) => entry !== incomingOrders[index])) setIncomingOrders(next);
  }, [orders, incomingOrders, isTerminalUnlocked, currentBranch.id]);

  // Pemantau pesanan pelanggan saat kasir TIDAK di tab POS/Dapur. Dulu seluruh
  // deteksi pesanan hanya hidup di POS/KDS: kasir yang membuka Meja, Shift,
  // Laporan, Pengaturan, atau portal owner tidak mendengar pesanan self-order
  // sama sekali. Pemantau ini hanya mengambil pesanan yang BERUBAH (bertarget id
  // atau sejak kursor), lalu membunyikan & mencatatnya di lonceng.
  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || !currentBranch.id || needsLiveOrders) return undefined;
    let active = true;
    const branchId = currentBranch.id;
    const startedAt = Date.now() - 90_000;
    let cursor = new Date(startedAt).toISOString();
    const handle = (rows: Order[]) => {
      if (!active) return;
      rows.forEach((order) => {
        const stamp = order.updatedAt || order.createdAt;
        if (stamp && stamp > cursor) cursor = stamp;
      });
      const scoped = rows.filter((order) => !order.branchId || order.branchId === branchId);
      if (!scoped.length) return;
      // Status yang sudah berubah di perangkat lain (mis. diterima kasir sebelah)
      // ikut diperbarui, agar daftar "belum diterima" tidak memakai salinan lama.
      setOrders((current) => {
        const byId = new Map(scoped.map((order) => [order.id, order] as [string, Order]));
        const newer = (order: Order) => {
          const row = byId.get(order.id);
          return row && (row.updatedAt || '') > (order.updatedAt || '') ? row : order;
        };
        return current.some((order) => newer(order) !== order) ? current.map(newer) : current;
      });
      setIncomingOrders((current) => current.filter((entry) => !scoped.some((order) => order.id === entry.id && isIncomingSettled(entry, order))));
      // Tracker bersama dengan pemantau POS/KDS: order yang sudah diberitahukan
      // di POS tidak berbunyi/tercetak dua kali di sini; order baru saat kasir
      // berada di tab lain (Meja/Shift/Pengaturan) tetap deteksi + auto-cetak.
      const { customerOrders, otherNewOrders, addedItemIds } = observeIncomingOrders(scoped, incomingTrackerRef.current);
      if (customerOrders.length > 0) {
        dispatchCustomerOrderAlertsRef.current(customerOrders, addedItemIds);
      } else if (otherNewOrders.length > 0 && profileRef.current.soundNotificationsEnabled !== false && activeTabRef.current !== 'kds') {
        playNewOrderSound(profileRef.current.soundPesananMasuk);
      }
    };
    const poll = () => { void listCloudOrdersSince(branchId, cursor).then(handle).catch(() => undefined); };
    const unsubscribe = subscribeCloudOrders(branchId, (changedIds) => {
      if (!active) return;
      if (changedIds && changedIds.length > 0 && changedIds.length <= 8) {
        void getCloudOrdersByIds(branchId, changedIds).then(handle).catch(poll);
      } else {
        poll();
      }
    });
    poll();
    const timer = window.setInterval(poll, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudReadiness.supabase, isTerminalUnlocked, isAttendanceTerminal, currentBranch.id, needsLiveOrders]);
  const needsLiveOperations = !isAttendanceTerminal && (systemPortal === 'KASIR' || ['tables', 'inventory', 'settings', 'selforder'].includes(activeTab));
  const needsShiftSnapshot = !isAttendanceTerminal && systemPortal === 'KASIR' && ['pos', 'kds', 'shift'].includes(activeTab);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || !currentBranch.id || !needsLiveOrders) return;
    let active = true;
    const branchId = currentBranch.id;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isRuntimeActive = () => active && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    // Penanda muat awal hanya untuk retry; notifikasi tidak lagi ditahan oleh
    // isFirstLoad — tracker bersama (baseline + knownQty/notifiedQty) yang
    // memutuskan order mana yang baru/bertambah.
    let isFirstLoad = true;
    let isRefreshing = false;
    let refreshQueued = false;
    let realtimeState: RealtimeConnectionState = 'CONNECTING';
    const branchMountedAt = Date.now();
    let lastFallbackAt = 0;
    let tableRefreshTimer = 0;
    // Waktu sinkron terakhir untuk penyelaras INKREMENTAL (hemat egress).
    let lastSyncAt = orderCursorRef.current.branchId === branchId ? orderCursorRef.current.cursor : '';
    // Kursor sinkron diambil dari updatedAt milik SERVER, bukan jam perangkat.
    // Jam tablet yang meleset (atau balapan saat request berlangsung) bisa
    // membuat order terlewat permanen dari layar kasir.
    // Gabungkan order TANPA menimpa data yang lebih baru. Tanpa penjaga ini,
    // snapshot lama yang tiba terlambat (request tumpang-tindih / refetch
    // bertarget) menimpa status terkini -> order yang sudah LUNAS/SELESAI
    // muncul lagi di daftar aktif, bahkan order hari kemarin.
    const mergeOrderInto = (map: Map<string, Order>, incoming: Order) => {
      const existing = map.get(incoming.id);
      if (existing) {
        const incomingStamp = incoming.updatedAt || incoming.createdAt || '';
        const existingStamp = existing.updatedAt || existing.createdAt || '';
        if (incomingStamp && existingStamp && incomingStamp < existingStamp) return;
      }
      map.set(incoming.id, incoming);
    };

    const advanceCursor = (rows: Order[]) => {
      rows.forEach((order) => {
        const stamp = order.updatedAt || order.createdAt;
        if (stamp && stamp > lastSyncAt) lastSyncAt = stamp;
      });
      orderCursorRef.current = { branchId, cursor: lastSyncAt };
    };
    let consecutiveRefreshFailures = 0;
    let initialRetryTimer = 0;
    const refresh = () => {
      if (isRefreshing) { refreshQueued = true; return; }
      isRefreshing = true;
      void listCloudOrders(branchId)
        .then((cloudOrders) => {
          if (!isRuntimeActive()) return;
          const { customerOrders, otherNewOrders, addedItemIds } = observeIncomingOrders(cloudOrders, incomingTrackerRef.current);
          if (customerOrders.length > 0) {
            dispatchCustomerOrderAlertsRef.current(customerOrders, addedItemIds);
          } else if (
            otherNewOrders.length > 0
            && profileRef.current.soundNotificationsEnabled !== false
            && activeTabRef.current !== 'kds'
          ) {
            playNewOrderSound(profileRef.current.soundPesananMasuk);
          }
          // Saat Supabase aktif, database adalah satu-satunya sumber kebenaran.
          // Order lokal tidak boleh disisipkan ke layar cloud karena dapat membuat
          // kasir/KDS melihat transaksi yang belum pernah diterima server.
          setOrders((current) => applyOrderSnapshot(current, cloudOrders));
          advanceCursor(cloudOrders);
          isFirstLoad = false;
          consecutiveRefreshFailures = 0;
          window.clearTimeout(initialRetryTimer);

          setOrderSyncHealth((current) => ({ ...current, lastSuccessfulSync: Date.now() }));
          advanceCursor(cloudOrders);
          branchRuntimeGuardRef.current.recordSync(runtimeToken, 'ORDERS');
        })
        .catch((error) => {
          consecutiveRefreshFailures += 1;
          if (isRuntimeActive() && isFirstLoad && consecutiveRefreshFailures < 3) {
            window.clearTimeout(initialRetryTimer);
            initialRetryTimer = window.setTimeout(refresh, 600 * consecutiveRefreshFailures);
            return;
          }
          showPushToast('Sinkronisasi Order Tertunda', error instanceof Error ? error.message : 'Order cloud belum dapat dimuat.');
        })
        .finally(() => {
          isRefreshing = false;
          if (refreshQueued && isRuntimeActive()) { refreshQueued = false; refresh(); }
        });
    };
    // Refetch BERTARGET: ambil hanya order yang berubah lalu merge ke state —
    // jauh lebih hemat egress daripada mengunduh ulang seluruh daftar (~150 order)
    // pada setiap event realtime. Notifikasi suara & auto-cetak tetap dijalankan.
    // Penyelaras BERKALA: ambil hanya order yang BERUBAH sejak sinkron terakhir,
    // bukan mengunduh ulang 150 order + item (~300KB) tiap 120 detik. Inilah
    // sumber egress terbesar yang tersisa (ratusan MB/hari per terminal).
    const syncIncremental = () => {
      if (!lastSyncAt) { refresh(); return; }
      const since = lastSyncAt;
      void listCloudOrdersSince(branchId, since)
        .then((changed) => {
          if (!isRuntimeActive()) return;
          // Halaman PENUH berarti server memotong hasilnya: masih ada order
          // berubah yang tidak ikut terkirim. advanceCursor memakai updatedAt
          // TERTINGGI, jadi memajukan kursor di sini akan melompati sisanya
          // selamanya -- dan yang terlewat justru order TERLAMA, yaitu bill
          // yang masih terbuka dan belum lunas. Kasir kehilangan tagihan dari
          // layarnya tanpa tanda apa pun sampai halaman dimuat ulang.
          //
          // Penulis sudah menutup jalur serupa untuk jam perangkat yang meleset
          // (lihat komentar pada lastSyncAt); ini pintu kedua ke kegagalan yang
          // sama. Jatuhkan ke muat ulang penuh: jarang terjadi (tablet bangun
          // dari tidur lama, atau operasi massal) dan benar saat terjadi.
          // refresh() mencatat kesehatan sinkron & memajukan kursornya sendiri.
          if (changed.length >= INCREMENTAL_ORDER_SYNC_LIMIT) { refresh(); return; }
          advanceCursor(changed);
          setOrderSyncHealth((current) => ({ ...current, lastSuccessfulSync: Date.now() }));
          branchRuntimeGuardRef.current.recordSync(runtimeToken, 'ORDERS');
          if (changed.length === 0) return;
          const scoped = changed.filter((order) => !order.branchId || order.branchId === branchId);
          if (scoped.length === 0) return;
          // Tracker bersama: deteksi tidak bergantung isFirstLoad dan tidak
          // menggandakan notifikasi/auto-cetak saat respons datang terlambat.
          const { customerOrders, otherNewOrders, addedItemIds } = observeIncomingOrders(scoped, incomingTrackerRef.current);
          setOrders((current) => {
            const map = new Map(current.map((order) => [order.id, order] as [string, Order]));
            scoped.forEach((order) => mergeOrderInto(map, order));
            return [...map.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          });
          if (customerOrders.length > 0) {
            dispatchCustomerOrderAlertsRef.current(customerOrders, addedItemIds);
          } else if (otherNewOrders.length > 0 && profileRef.current.soundNotificationsEnabled !== false && activeTabRef.current !== 'kds') {
            playNewOrderSound(profileRef.current.soundPesananMasuk);
          }
        })
        .catch(() => { /* jaringan sesaat; siklus berikutnya menyusul */ });
    };

    const applyOrderUpdates = (changedIds: string[]) => {
      void getCloudOrdersByIds(branchId, changedIds).then((batch) => {
        if (!isRuntimeActive()) return;
        const requestedIds = new Set(changedIds);
        const fetched = batch.filter((order) => requestedIds.has(order.id) && order.branchId === branchId);
        // Hanya respons batch SUKSES boleh membuktikan order telah dihapus.
        // Error jaringan/otorisasi masuk catch dan tidak menghapus state layar.
        const returnedIds = new Set(fetched.map((order) => order.id));
        const deletedIds = new Set(changedIds.filter((id) => !returnedIds.has(id)));

        setOrders((current) => {
          const map = new Map(current.map((order) => [order.id, order] as [string, Order]));
          deletedIds.forEach((id) => map.delete(id));
          fetched.forEach((order) => mergeOrderInto(map, order));
          return [...map.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        });

        const { customerOrders, otherNewOrders, addedItemIds } = observeIncomingOrders(fetched, incomingTrackerRef.current);
        if (customerOrders.length > 0) {
          dispatchCustomerOrderAlertsRef.current(customerOrders, addedItemIds);
        } else if (otherNewOrders.length > 0 && profileRef.current.soundNotificationsEnabled !== false && activeTabRef.current !== 'kds') {
          playNewOrderSound(profileRef.current.soundPesananMasuk);
        }

        setOrderSyncHealth((current) => ({ ...current, lastSuccessfulSync: Date.now() }));
        branchRuntimeGuardRef.current.recordSync(runtimeToken, 'ORDERS');
      }).catch(() => { /* jaringan sesaat — event/fallback berikutnya menyusul */ });
    };

    // Status meja hanya dirender kasir. KDS menerima banyak update status dapur
    // tetapi tidak memerlukan snapshot meja; menarik seluruh daftar pada setiap
    // event order adalah request/log yang murni terbuang. Di POS, ringkas event
    // beruntun menjadi satu refresh agar klaim/bebas meja dari self-order tetap
    // terlihat cepat.
    const scheduleBranchTableRefresh = () => {
      if (!['pos', 'tables', 'settings', 'selforder'].includes(activeTabRef.current)) return;
      window.clearTimeout(tableRefreshTimer);
      tableRefreshTimer = window.setTimeout(() => {
        void refreshBranchTables(branchId).catch(() => undefined);
      }, 350);
    };

    lastFallbackAt = Date.now();
    syncOrdersRef.current = () => {
      // Throttle 10 detik, BERBAGI jam dengan interval fallback. Tanpa ini setiap
      // ketukan tab memicu satu permintaan: kasir yang bolak-balik POS <-> KDS
      // menghasilkan puluhan sinkron beruntun. Berbagi jam juga mencegah interval
      // ikut menembak ulang tepat setelah sinkron pindah-tab.
      if (Date.now() - lastFallbackAt < 10_000) return;
      lastFallbackAt = Date.now();
      syncIncremental();
      scheduleBranchTableRefresh();
    };
    syncIncremental();
    const unsubscribe = subscribeCloudOrders(
      branchId,
      (changedIds) => {
        if (!isRuntimeActive()) return;
        setOrderSyncHealth((current) => ({ ...current, lastRealtimeEvent: Date.now() }));
        branchRuntimeGuardRef.current.recordRealtime(runtimeToken, 'ORDERS');
        // Bertarget bila id order diketahui & jumlahnya wajar; selain itu full.
        if (changedIds && changedIds.length > 0 && changedIds.length <= 8) {
          applyOrderUpdates(changedIds);
        } else {
          refresh();
        }
        scheduleBranchTableRefresh();
      },
      (state) => {
        if (!isRuntimeActive()) return;
        const recovered = realtimeState === 'DEGRADED' && state === 'HEALTHY';
        realtimeState = state;
        setOrderSyncHealth((current) => ({ ...current, connectionState: state }));
        branchRuntimeGuardRef.current.recordConnection(runtimeToken, 'ORDERS', state);
        if (recovered) {
          refresh();
          scheduleBranchTableRefresh();
        }
      },
    );
    const fallbackTimer = window.setInterval(() => {
      if (!isRuntimeActive() || document.visibilityState !== 'visible') return;
      const visibleTab = activeTabRef.current;
      // Fast reconciliation for the first minute after switching outlet.
      // Afterwards Broadcast remains primary and polling becomes a sparse
      // safety net, keeping free-tier traffic low.
      const warmup = Date.now() - branchMountedAt < 60_000;
      // Saat DEGRADED, JANGAN full-refetch tiap 5 detik — itu memicu meltdown
      // (300KB × tiap 5s × banyak terminal -> DB makin jenuh -> tetap degraded).
      // Perlonggar jauh supaya DB bisa pulih dan realtime re-heal.
      // ORDER SENGAJA TETAP 2 MENIT. Ini data paling sensitif waktu: bila broadcast
      // gagal diam-diam, KDS bisa terlambat melihat pesanan, dan lima menit di dapur
      // itu lama. Penghematan invokasi dicari dari polling operasi dan shift yang
      // isinya jarang berubah, bukan dari sini.
      const fallbackDelay = realtimeState === 'HEALTHY'
        ? (warmup ? 15_000 : 120_000)
        : visibleTab === 'pos' ? 25_000 : visibleTab === 'kds' ? 30_000 : 60_000;
      if (!fallbackDelay || Date.now() - lastFallbackAt < fallbackDelay) return;
      lastFallbackAt = Date.now();
      syncIncremental();
    }, 5_000);
    // Throttle 20 dtk. focus + visibilitychange + online menyala berkali-kali
    // tiap kali staf berpindah aplikasi atau mengunci layar; tanpa throttle satu
    // ketukan bisa memicu beberapa sinkron beruntun.
    let lastVisibleSyncAt = 0;
    const reconcileVisible = () => {
      if (!isRuntimeActive() || document.visibilityState !== 'visible') return;
      if (Date.now() - lastVisibleSyncAt < 15_000) return;
      lastVisibleSyncAt = Date.now();
      syncIncremental();
    };
    window.addEventListener('focus', reconcileVisible);
    window.addEventListener('online', reconcileVisible);
    document.addEventListener('visibilitychange', reconcileVisible);
    return () => {
      active = false;
      syncOrdersRef.current = null;
      window.clearTimeout(initialRetryTimer);
      window.clearTimeout(tableRefreshTimer);
      window.clearInterval(fallbackTimer);
      window.removeEventListener('focus', reconcileVisible);
      window.removeEventListener('online', reconcileVisible);
      document.removeEventListener('visibilitychange', reconcileVisible);
      unsubscribe();
    };
    // needsLiveOrders menggantikan systemPortal + activeTab: ketiganya sudah
    // terangkum di dalamnya, dan hanya PERUBAHAN KEBUTUHAN yang boleh memicu
    // langganan realtime dibangun ulang.
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, needsLiveOrders]);

  // Berpindah POS <-> KDS tidak membangun ulang langganan realtime. Saat masuk
  // ke salah satunya, terminal tetap menyelaraskan cursor inkremental agar layar
  // baru langsung menampilkan keadaan terkini.
  // Biayanya kini hanya beberapa KB: kursor sinkron sudah bertahan lintas tab,
  // sehingga ini bukan lagi full refetch yang dulu memboroskan egress.
  useEffect(() => {
    if (!needsLiveOrders) return;
    syncOrdersRef.current?.();
  }, [activeTab, needsLiveOrders]);

  // Shift tidak lagi membuka kanal realtime. Buka/tutup shift pada terminal
  // pelaku sudah memperbarui state langsung; terminal lain memakai snapshot
  // saat masuk/fokus dan rekonsiliasi lima menit. Ini sengaja menjaga WebSocket
  // privat hanya untuk order POS/KDS tanpa menjadikan status shift browser-local.
  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || !currentBranch.id || !needsShiftSnapshot) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isRuntimeCurrent = () => !cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    let requestSequence = 0;
    let syncErrorShown = false;
    let lastSnapshotAt = 0;
    let lastForegroundSyncAt = 0;

    setIsShiftStatusLoading(true);
    setCurrentShift((current) => current.branchId === branchId ? current : createInactiveShift(branchId));

    const syncShiftFromCloud = async (force = false) => {
      if (isClosingShiftRef.current) return;
      if (!force && Date.now() - lastSnapshotAt < 300_000) return;
      lastSnapshotAt = Date.now();
      const sequence = ++requestSequence;
      try {
        const cloudShift = await getCloudActiveShift(branchId);
        if (!isRuntimeCurrent() || sequence !== requestSequence || isClosingShiftRef.current) return;
        setCurrentShift(cloudShift || createInactiveShift(branchId));
        setIsShiftStatusLoading(false);
        branchRuntimeGuardRef.current.recordSync(runtimeToken, 'SHIFT');
        syncErrorShown = false;
      } catch (error) {
        if (!isRuntimeCurrent() || sequence !== requestSequence || syncErrorShown) return;
        syncErrorShown = true;
        if (error instanceof ShiftServiceError && error.status === 401) clearTerminalSessionState();
        showPushToast(
          'Status Shift Belum Tersinkron',
          error instanceof Error ? error.message : 'Data shift pusat belum dapat dibaca.',
        );
      }
    };

    lastForegroundSyncAt = Date.now();
    void syncShiftFromCloud(true);
    let shiftRealtimeState: RealtimeConnectionState = 'CONNECTING';
    const unsubscribeShift = subscribeCloudShift(
      branchId,
      () => {
        if (!isRuntimeCurrent()) return;
        branchRuntimeGuardRef.current.recordRealtime(runtimeToken, 'SHIFT');
        void syncShiftFromCloud(true);
      },
      (state) => {
        if (!isRuntimeCurrent()) return;
        const recovered = shiftRealtimeState === 'DEGRADED' && state === 'HEALTHY';
        shiftRealtimeState = state;
        branchRuntimeGuardRef.current.recordConnection(runtimeToken, 'SHIFT', state);
        if (recovered) void syncShiftFromCloud(true);
      },
    );
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void syncShiftFromCloud();
    }, 60_000);
    const syncWhenVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastForegroundSyncAt < 60_000) return;
      lastForegroundSyncAt = Date.now();
      void syncShiftFromCloud(true);
    };
    window.addEventListener('focus', syncWhenVisible);
    window.addEventListener('online', syncWhenVisible);
    document.addEventListener('visibilitychange', syncWhenVisible);
    return () => {
      cancelled = true;
      unsubscribeShift();
      window.clearInterval(pollTimer);
      window.removeEventListener('focus', syncWhenVisible);
      window.removeEventListener('online', syncWhenVisible);
      document.removeEventListener('visibilitychange', syncWhenVisible);
    };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, needsShiftSnapshot]);

  // Kanal realtime operasional cabang (dipulihkan untuk VPS self-hosted):
  // menyinkronkan ON/OFF meja, stok bahan baku, ketersediaan menu, condiment,
  // dan konfigurasi cabang antar-terminal secara instan (< 1 detik).
  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || !currentBranch.id || !needsLiveOperations) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    const branchName = currentBranch.name;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isRuntimeCurrent = () => !cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    let opsRealtimeState: RealtimeConnectionState = 'CONNECTING';

    const refreshDomainSnapshot = async (tasks: Promise<unknown>[]) => {
      if (tasks.length === 0) return;
      await Promise.allSettled(tasks);
      if (isRuntimeCurrent()) {
        branchRuntimeGuardRef.current.recordSync(runtimeToken, 'OPERATIONS');
      }
    };

    const unsubscribeOps = subscribeBranchOperations(
      branchId,
      (changedTables) => {
        if (!isRuntimeCurrent()) return;
        branchRuntimeGuardRef.current.recordRealtime(runtimeToken, 'OPERATIONS');
        const tasks: Promise<unknown>[] = [];

        if (changedTables.has('restaurant_tables')) {
          tasks.push(refreshBranchTables(branchId));
        }

        if (changedTables.has('menu_items') || changedTables.has('menu_item_ingredients')) {
          tasks.push(refreshCloudCatalog(branchId, branchName));
        } else if (changedTables.has('raw_materials')) {
          tasks.push(refreshBranchRawMaterials(branchId, branchName));
        }

        if (changedTables.has('condiment_groups') || changedTables.has('condiment_options')) {
          tasks.push(
            listCloudCondiments(branchId).then((groups) => {
              if (!isRuntimeCurrent()) return;
              setCondimentGroups(groups);
              condimentLoadedBranchRef.current = branchId;
            }),
          );
        }

        if (changedTables.has('branch_operational_config')) {
          tasks.push(
            Promise.all([getCloudBranchOperationalConfig(branchId), getCloudTenantBrand()]).then(
              ([config, tenantBrand]) => {
                if (!isRuntimeCurrent()) return;
                setBranchOperationalConfig(config);
                setIsSelfOrderSystemEnabled(config.selfOrderEnabled);
                setProfile({
                  ...DBStorage.getProfile(),
                  ...tenantBrand,
                  ...(config.profileOverrides || {}),
                  isSelfOrderEnabled: config.selfOrderEnabled,
                });
              },
            ),
          );
        }

        if (changedTables.has('expense_income_records') && activeTabRef.current === 'shift') {
          tasks.push(
            listCloudExpenseRecords(branchId).then((records) => {
              if (isRuntimeCurrent()) setExpenseRecords(records);
            }),
          );
        }

        void refreshDomainSnapshot(tasks);
      },
      (state) => {
        if (!isRuntimeCurrent()) return;
        const recovered = opsRealtimeState === 'DEGRADED' && state === 'HEALTHY';
        opsRealtimeState = state;
        branchRuntimeGuardRef.current.recordConnection(runtimeToken, 'OPERATIONS', state);
        if (recovered) {
          void refreshDomainSnapshot([
            refreshBranchTables(branchId),
            refreshBranchRawMaterials(branchId, branchName),
          ]);
        }
      },
    );

    return () => {
      cancelled = true;
      unsubscribeOps();
    };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, currentBranch.name, needsLiveOperations]);

  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || !currentBranch.id || !['pos', 'kds', 'settings', 'selforder'].includes(activeTab)) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    // POS/KDS/Settings berbagi snapshot condiment per cabang. Tanpa kanal
    // operations, data dimuat sekali saat diperlukan dan mutasi layar yang sama
    // langsung memperbarui state resmi yang baru tersimpan.
    if (condimentLoadedBranchRef.current === branchId || condimentLoadingBranchRef.current === branchId) return;
    condimentLoadingBranchRef.current = branchId;
    setCondimentGroups([]);
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isCurrent = () => !cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    void listCloudCondiments(branchId).then((groups) => {
      if (isCurrent()) {
        // Array kosong adalah snapshot valid. Menahannya akan membocorkan
        // condiment cabang sebelumnya ke cabang yang belum punya konfigurasi.
        setCondimentGroups(groups);
        condimentLoadedBranchRef.current = branchId;
      }
    }).catch((error) => {
      if (isCurrent()) showPushToast('Condiment Belum Tersinkron', error instanceof Error ? error.message : 'Konfigurasi condiment cloud gagal dibaca.');
    }).finally(() => {
      if (condimentLoadingBranchRef.current === branchId) condimentLoadingBranchRef.current = '';
    });
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, activeTab]);

  useEffect(() => {
    // Laporan memuat data kas dan histori shift di callback snapshot sesuai
    // cabang terpilih. Effect ini khusus layar operasional shift.
    const needsFinance = activeTab === 'shift';
    if (!cloudReadiness.supabase || !isTerminalUnlocked || isAttendanceTerminal || !currentBranch.id || !needsFinance) return;
    let cancelled = false;
    const branchId = currentBranch.id;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const isCurrent = () => !cancelled && branchRuntimeGuardRef.current.isCurrent(runtimeToken);
    const refreshFinance = () => void Promise.all([
      listCloudExpenseRecords(branchId),
      listCloudShiftHistory(branchId),
    ])
      .then(([records, history]) => {
        if (isCurrent()) {
          setExpenseRecords(records);
          setShiftHistory(history);
        }
      })
      .catch((error) => {
        if (isCurrent()) showPushToast('Kas Cabang Belum Tersinkron', error instanceof Error ? error.message : 'Pengeluaran dan pemasukan gagal dimuat.');
      });
    refreshFinance();
    return () => { cancelled = true; };
  }, [isAttendanceTerminal, isTerminalUnlocked, currentBranch.id, activeTab]);

  const refreshCloudStaff = async () => {
    const staff = await listCloudStaff();
    setStaffAccounts(staff);
  };

  const permissionsForRole = (role: UserAccount['role']) => {
    const rule = accessControl.find((item) => item.role === role);
    if (!rule) return undefined;
    const { role: _role, ...permissions } = rule;
    return permissions;
  };

  const saveStaff = async (staff: UserAccount) => {
    if (!cloudReadiness.supabase) {
      setStaffAccounts(DBStorage.saveStaff(staff));
      showPushToast('Staff Disimpan', `Detail akun staf ${staff.name} berhasil diperbarui.`);
      return;
    }
    try {
      const enriched = {
        ...staff,
        permissions: staff.permissions || permissionsForRole(staff.role),
      };
      if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(staff.id)) await updateCloudStaff(enriched);
      else await createCloudStaff(enriched);
      await refreshCloudStaff();
      showPushToast('Staff Disimpan', `Akun, role, outlet, jadwal, dan PIN ${staff.name} telah tersimpan aman.`);
    } catch (error) {
      showPushToast('Staff Gagal Disimpan', error instanceof Error ? error.message : 'Operasi staff gagal.');
      throw error;
    }
  };

  const removeStaff = async (id: string) => {
    if (!cloudReadiness.supabase) {
      setStaffAccounts(DBStorage.deleteStaff(id));
      showPushToast('Staff Dihapus', 'Akun staf berhasil dihapus.');
      return;
    }
    try {
      await deactivateCloudStaff(id);
      await refreshCloudStaff();
      showPushToast('Staff Dinonaktifkan', 'Sesi dan akses outlet staff telah dinonaktifkan.');
    } catch (error) {
      showPushToast('Staff Gagal Dinonaktifkan', error instanceof Error ? error.message : 'Operasi staff gagal.');
      throw error;
    }
  };

  const saveAccessRules = async (rules: AccessControlRule[]) => {
    if (!cloudReadiness.supabase) {
      setAccessControl(rules);
      DBStorage.saveAccessControl(rules);
      return;
    }
    try {
      await Promise.all(staffAccounts.map((staff) => {
        const rule = rules.find((item) => item.role === staff.role);
        if (!rule) return Promise.resolve();
        const { role: _role, ...permissions } = rule;
        // Kirim HANYA izin — bukan seluruh data staf. Mengirim data penuh membuat
        // server menulis ulang profil, meng-hash ulang PIN (bcrypt), dan membangun
        // ulang jadwal untuk tiap staf: lambat dan berisiko menimpa PIN.
        return updateCloudStaffPermissions(staff.id, permissions as Record<string, boolean>);
      }));
      setAccessControl(rules);
      await refreshCloudStaff();
      showPushToast('Hak Akses Tersimpan', 'Matriks role telah diterapkan ke membership seluruh staff yang dapat Anda kelola.');
    } catch (error) {
      showPushToast('Sinkronisasi Hak Akses Gagal', error instanceof Error ? error.message : 'Matriks akses cloud gagal diperbarui.');
      throw error;
    }
  };

  useEffect(() => {
    if (!activeAccessRule || canAccessTab(activeAccessRule, activeTab)) return;
    const destination = getDefaultAccessDestination(activeAccessRule, activeUser.role);
    if (!destination.tab) {
      setIsPinModalOpen(true);
      return;
    }
    setSystemPortal(destination.portal);
    setActiveTab(destination.tab);
  }, [accessControl, activeUser.role, activeUser.permissions, activeTab]);

  useEffect(() => {
    if (!cloudReadiness.supabase) {
      setIsSessionValidated(true);
      return;
    }

    const validateCloudSession = async () => {
      const hasLocalUnlock = sessionStorage.getItem(TERMINAL_SESSION_KEY) === 'unlocked';
      const branchId = normalizeBranchId(sessionStorage.getItem(TERMINAL_BRANCH_KEY));
      if (!hasLocalUnlock || !branchId) {
        clearTerminalSessionState();
        setIsSessionValidated(true);
        return;
      }
      try {
        const supabase = getSupabase();
        const { data: userData } = await supabase.auth.getUser();
        const user = userData.user;
        if (!user) throw new Error('No session');
        const [{ data: profile }, { data: memberships }] = await Promise.all([
          supabase.from('user_profiles').select('display_name,is_active').eq('user_id', user.id).maybeSingle(),
          supabase.from('branch_members').select('branch_id,role,permissions,is_active').eq('user_id', user.id).eq('is_active', true),
        ]);
        const membership = memberships?.find((item) => item.branch_id === branchId);
        if (!profile?.is_active || !membership?.is_active) throw new Error('Inactive session');
        const cloudBranches = await listCloudBranches();
        const branch = cloudBranches.find((item) => item.id === branchId);
        if (!branch) throw new Error('Unknown branch');
        const restoredUser: UserAccount = {
          id: user.id,
          name: profile.display_name || 'Staff',
          pin: '',
          role: membership.role as UserAccount['role'],
          branchIds: (memberships || []).map((item) => item.branch_id),
          permissions: membership.permissions || {},
          isActive: true,
        };
        setActiveUser(restoredUser);
        setBranches(cloudBranches);
        setCurrentBranch(branch);
        setIsAttendanceMode(sessionStorage.getItem(TERMINAL_MODE_KEY) === 'ATTENDANCE');
        setIsTerminalUnlocked(true);
        setIsPinModalOpen(false);
      } catch {
        clearTerminalSessionState();
      } finally {
        setIsSessionValidated(true);
      }
    };
    void validateCloudSession();
  }, []);

  // 4. Online/Offline & Sync Queue State
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(() => cloudReadiness.supabase ? 0 : DBStorage.getOfflineQueue().length);
  const [orderSyncHealth, setOrderSyncHealth] = useState<SyncHealth>({ connectionState: 'CONNECTING', lastSuccessfulSync: null, lastRealtimeEvent: null });
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const systemPortalRef = useRef(systemPortal);
  systemPortalRef.current = systemPortal;

  // 5. Toast Push Notifications State
  const [toastNotification, setToastNotification] = useState<{ title: string; message: string; failed?: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  // Flag to block an in-flight cloud shift snapshot immediately after closeShift
  // so a delayed response cannot overwrite the newly saved CLOSED shift.
  const isClosingShiftRef = useRef<boolean>(false);

  // 6. Modals State
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState<boolean>(false);
  const [activeCheckoutOrder, setActiveCheckoutOrder] = useState<Partial<Order> | null>(null);
  // Sinyal ke CashierView agar keranjang dikosongkan setelah pembayaran sukses —
  // mencegah kasir membayar ulang keranjang yang sama (order dobel).
  const [paymentSuccessSignal, setPaymentSuccessSignal] = useState<{ orderId: string; requestId: number } | null>(null);

  const [isSelfOrderModalOpen, setIsSelfOrderModalOpen] = useState<boolean>(false);
  const [isTableManagementOpen, setIsTableManagementOpen] = useState<boolean>(false);
  const [tableManagementTab, setTableManagementTab] = useState<AvailabilityTab>('TABLES');
  const openTableManagement = (tab: AvailabilityTab) => {
    setTableManagementTab(tab);
    setIsTableManagementOpen(true);
  };
  const soldOutCount = countUnavailableOptions(condimentGroups) + menuItems.filter((item) => item.isAvailable === false).length;
  const outOfStockMenuIds = useMemo(
    () => new Set(effectiveMenuItems.filter((item) => item.isAvailable === false).map((item) => item.id)),
    [effectiveMenuItems],
  );
  const [isQuickTableModalOpen, setIsQuickTableModalOpen] = useState<boolean>(false);
  const [isQrPrintOpen, setIsQrPrintOpen] = useState<boolean>(false);
  const [selectedSelfOrderTable, setSelectedSelfOrderTable] = useState<string>('1');
  const [tableSelectionRequest, setTableSelectionRequest] = useState<{ tableNumber: string; requestId: number } | null>(null);

  const [isPrinterModalOpen, setIsPrinterModalOpen] = useState<boolean>(false);
  const [isQuickAccessMenuOpen, setIsQuickAccessMenuOpen] = useState(false);

  // Listen to Online/Offline events
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Session expiry watcher: auto-lock terminal when session expires
  useEffect(() => {
    if (!cloudReadiness.supabase || !isTerminalUnlocked) return;
    
    const unsubscribe = watchSessionExpiry(() => {
      // Session expired - lock terminal immediately
      void logoutTerminal();
      showPushToast(
        'Sesi Berakhir',
        'Sesi login telah berakhir. Terminal dikunci untuk keamanan. Silakan login kembali.'
      );
    });

    return unsubscribe;
  }, [isTerminalUnlocked]);

  const showPushToast = (title: string, message: string, durationMs?: number) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    const failed = isFailureNotice(title);
    setToastNotification({ title, message, failed });
    toastTimerRef.current = window.setTimeout(() => {
      setToastNotification(null);
      toastTimerRef.current = null;
    }, durationMs || (failed ? 8000 : 4000));
  };

  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    condimentCloudSaveTimers.forEach((timer) => window.clearTimeout(timer));
    condimentCloudSaveTimers.clear();
  }, []);

  const ensureOpenShift = (actionLabel: string): boolean => {
    const isShiftOpen = currentShift.status === 'OPEN';
    if (isShiftOpen) return true;

    setSystemPortal('KASIR');
    setActiveTab('shift');
    showPushToast('Shift Belum Dibuka', `Buka shift kasir aktif untuk ${currentBranch.name} sebelum ${actionLabel}.`);
    return false;
  };

  // Rekonsiliasi manual: muat ulang snapshot resmi dari cloud.
  const handleManualSync = async () => {
    if (cloudReadiness.supabase && !isOnline) {
      showPushToast('Sinkronisasi Gagal', 'Terminal sedang offline. Tidak ada transaksi lokal yang dibuat.');
      return;
    }
    if (cloudReadiness.supabase && systemPortal === 'OWNER' && activeTab === 'superowner') {
      ownerMonitorRefreshRef.current?.();
      setPendingSyncCount(0);
      showPushToast('Dashboard Dimuat Ulang', 'Snapshot lintas cabang sedang diambil dari cloud.');
      return;
    }
    if (cloudReadiness.supabase && isOnline) {
      const [cloudOrders, cloudTables, catalog, expenses, cloudShift] = await Promise.all([
        listCloudOrders(currentBranch.id),
        listCloudTables(currentBranch.id),
        listCloudCatalog(currentBranch.id),
        listCloudExpenseRecords(currentBranch.id),
        getCloudActiveShift(currentBranch.id),
      ]);
      setOrders((current) => applyOrderSnapshot(current, cloudOrders));
      setTables((existing) => [...existing.filter((table) => table.branchId !== currentBranch.id), ...cloudTables]);
      setMenuItems(catalog.menuItems);
      setRawMaterials(catalog.rawMaterials.map((material) => ({ ...material, branchName: currentBranch.name })));
      setExpenseRecords(expenses);
      setCurrentShift(cloudShift || createInactiveShift(currentBranch.id));
      // Antrean versi lama tidak lagi dikirim ke cloud.
      DBStorage.clearOfflineQueue();
    }
    setPendingSyncCount(0);
    showPushToast('Sinkronisasi Realtime Sukses', 'Data dimuat ulang dari cloud sebagai sumber kebenaran terminal.');
  };

  // Order Handlers
  const refreshBranchTables = async (branchId = currentBranch.id) => {
    if (!cloudReadiness.supabase || !branchId) return;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const cloudTables = await listCloudTables(branchId);
    if (!branchRuntimeGuardRef.current.isCurrent(runtimeToken)) return;
    setTables((existing) => [...existing.filter((table) => table.branchId !== branchId), ...cloudTables]);
  };

  // Segarkan saldo bahan baku cabang setelah pembayaran / void agar angka stok
  // pada kartu POS & Inventory langsung sinkron (termasuk order merchant online).
  const refreshBranchRawMaterials = async (branchId = currentBranch.id, branchName = currentBranch.name) => {
    if (!cloudReadiness.supabase || !branchId) return;
    const runtimeToken = branchRuntimeGuardRef.current.snapshot(branchId);
    const mats = await listCloudRawMaterials(branchId);
    if (!branchRuntimeGuardRef.current.isCurrent(runtimeToken)) return;
    setRawMaterials((existing) => [
      ...existing.filter((material) => material.branchId !== branchId),
      ...mats.map((material) => ({ ...material, branchName })),
    ]);
  };

  const refreshOrder = async (orderId: string, branchId = currentBranch.id) => {
    if (!isCloudOrderId(orderId)) return;
    const latest = await getCloudOrder(branchId, orderId).catch(() => null);
    if (latest) setOrders((current) => upsertOrder(current, latest));
  };

  const refreshActiveShift = async () => {
    const shift = await getCloudActiveShift(currentBranch.id);
    if (!isClosingShiftRef.current) setCurrentShift(shift || createInactiveShift(currentBranch.id));
  };

  // Server menolak karena data di layar tertinggal (409): muat yang terbaru
  // supaya ketukan berikutnya langsung berhasil.
  const isStaleRejection = (error: unknown) => (error as { status?: number } | null)?.status === 409;
  const recoverFromStale = async (orderId: string) => {
    await Promise.allSettled([refreshOrder(orderId), refreshActiveShift(), refreshBranchTables()]);
  };

  const handleSaveHoldOrder = async (draftOrder: Order): Promise<boolean> => {
    if (!ensureOpenShift('menyimpan transaksi')) return false;
    const persistedOrder = orders.find((order) => order.id === draftOrder.id);
    if (persistedOrder?.paymentStatus === 'PAID' || persistedOrder?.status === 'CANCELLED') {
      showPushToast('Pesanan Terkunci', 'Pesanan lunas atau dibatalkan tidak dapat diubah. Buat order baru untuk transaksi berikutnya.');
      return false;
    }
    let saved = draftOrder;
    if (cloudReadiness.supabase) {
      if (!isOnline) {
        showPushToast('Order Belum Disimpan', 'Terminal offline. Sambungkan internet lalu coba kembali.');
        return false;
      }
      try {
        saved = await submitCloudOrder(draftOrder);
        setOrders((current) => [saved, ...current.filter((order) => order.id !== draftOrder.id && order.id !== saved.id)]);
        // Penyegaran pasca-simpan bersifat best-effort: order SUDAH tersimpan di server di
        // titik ini. Tanpa .catch, kegagalan baca data meja melempar ke catch di bawah dan
        // menampilkan "Order Gagal Disimpan" untuk order yang sebenarnya masuk.
        await refreshBranchTables(saved.branchId).catch(() => undefined);
      } catch (error) {
        setIsShiftStatusLoading(false);
        if (isStaleRejection(error)) await recoverFromStale(draftOrder.id);
        showPushToast('Order Gagal Disimpan', error instanceof Error ? error.message : 'Cloud belum menerima transaksi. Silakan coba kembali.');
        return false;
      }
    } else {
      saved = DBStorage.saveOrder(draftOrder, isOnline);
      setOrders(DBStorage.getOrders());
      setRawMaterials(DBStorage.getRawMaterials());
      setTables(DBStorage.getTables());
      setCurrentShift(DBStorage.getCurrentShift());
    }
    showPushToast('Pesanan Disimpan', `Order ${formatOrderLabel(saved)} masuk antrean. Buka lewat Queue POS untuk melanjutkan.`);
    return true;
  };

  // Tagihan aktif lain di cabang ini yang boleh dibayar bersama.
  const joinableOrders = isPaymentModalOpen ? orders.filter((order) =>
    order.branchId === currentBranch.id
    && order.id !== activeCheckoutOrder?.id
    && order.paymentStatus !== 'PAID'
    && order.status !== 'CANCELLED'
    && order.total > 0
    && isCloudOrderId(order.id)
    && !isOnlineMerchantOrder(order)) : [];

  const handleOpenCheckoutModal = (draftOrder: Partial<Order>) => {
    if (!ensureOpenShift('membuka pembayaran')) return;
    const persistedOrder = orders.find((order) => order.id === draftOrder.id);
    if (persistedOrder?.paymentStatus === 'PAID' || persistedOrder?.status === 'CANCELLED') {
      showPushToast('Pesanan Terkunci', 'Pesanan ini sudah lunas atau dibatalkan dan tidak dapat dibayar ulang.');
      return;
    }
    // TIDAK memblokir pembayaran saat ada perubahan belum tersimpan.
    // handleProcessPayment sudah menyimpan perubahan lebih dulu (submitCloudOrder)
    // sebelum memanggil payCloudOrder, jadi menambah item lalu langsung Bayar
    // aman: sistem menyimpan otomatis. Penjaga lama memaksa kasir menekan Simpan
    // dua kali dan memperlambat antrean.
    setActiveCheckoutOrder(draftOrder);
    setIsPaymentModalOpen(true);
  };

  // Tamu bisa menambah pesanan saat layar bayar terbuka. Jangan biarkan kasir
  // menagih total lama: tutup layar bayar dan tampilkan isi terbaru.
  const isProcessingPaymentRef = useRef(false);
  useEffect(() => {
    if (!isPaymentModalOpen || isProcessingPaymentRef.current || !activeCheckoutOrder?.expectedItemIds) return;
    const latest = orders.find((order) => order.id === activeCheckoutOrder.id);
    if (!latest) return;
    const closed = latest.paymentStatus === 'PAID' || latest.status === 'CANCELLED';
    if (!closed && sameItemIds(itemIdsOf(latest.items), activeCheckoutOrder.expectedItemIds)) return;
    if (!closed && sameItemContent(latest.items, activeCheckoutOrder.items)) {
      setActiveCheckoutOrder({ ...activeCheckoutOrder, expectedItemIds: itemIdsOf(latest.items) });
      return;
    }
    setIsPaymentModalOpen(false);
    setActiveCheckoutOrder(null);
    showPushToast(
      closed ? 'Pesanan Sudah Tidak Aktif' : 'Isi Pesanan Berubah',
      closed ? 'Pesanan ini sudah dibayar atau dibatalkan dari perangkat lain.' : 'Periksa tambahannya di keranjang, lalu tekan Bayar lagi.',
    );
  }, [orders, isPaymentModalOpen, activeCheckoutOrder]);

  const handleProcessPayment = async (
    ...args: Parameters<typeof processPayment>
  ) => {
    if (isProcessingPaymentRef.current) return;
    isProcessingPaymentRef.current = true;
    try {
      await processPayment(...args);
    } finally {
      isProcessingPaymentRef.current = false;
    }
  };

  const refreshAfterPayment = async (branchId: string) => {
    await Promise.all([
      // Best-effort: pembayaran SUDAH tercatat di server. Tanpa .catch, jaringan goyang
      // saat baca data meja menampilkan "Pembayaran Gagal" untuk transaksi yang lunas —
      // kasir lalu meninju ulang dan pelanggan terkena dua kali.
      refreshBranchTables(branchId).catch(() => undefined),
      refreshBranchRawMaterials(branchId, currentBranch.name).catch(() => undefined),
    ]);
    try {
      const refreshedShift = await getCloudActiveShift(currentBranch.id);
      if (refreshedShift?.id === currentShift.id) setCurrentShift(refreshedShift);
    } catch (shiftError) {
      showPushToast(
        'Pembayaran Tersimpan',
        shiftError instanceof Error
          ? `Ringkasan shift akan disinkronkan ulang: ${shiftError.message}`
          : 'Ringkasan shift akan disinkronkan ulang.',
      );
    }
  };

  /** Bagi metode dan/atau gabung tagihan. Semua tagihan lunas bersama, atau tidak satu pun. */
  const handleProcessSettlement = async (request: SettlementRequest, shouldPrint: boolean) => {
    if (isProcessingPaymentRef.current || !activeCheckoutOrder) return;
    if (!ensureOpenShift('memproses pembayaran')) return;
    if (!isOnline) {
      showPushToast('Pembayaran Belum Diproses', 'Terminal offline. Sambungkan internet lalu coba kembali.');
      return;
    }
    isProcessingPaymentRef.current = true;
    const draft = activeCheckoutOrder as Order;
    let billId = draft.id;
    try {
      const stored = isCloudOrderId(draft.id) ? orders.find((order) => order.id === draft.id) : undefined;
      let bill = stored;
      if (!bill || hasUnsavedOrderChanges(draft, bill)) {
        const synced = await submitCloudOrder({ ...draft, paymentStatus: 'UNPAID' });
        bill = synced;
        billId = synced.id;
        // Bila pembayarannya gagal, percobaan berikutnya berangkat dari tagihan ini.
        setOrders((current) => upsertOrder(current, synced));
        setActiveCheckoutOrder((current) => current && current.id === draft.id
          ? { ...current, id: synced.id, orderNumber: synced.orderNumber, total: synced.total, expectedItemIds: itemIdsOf(synced.items) }
          : current);
      }
      const due = bill.total + request.joined.reduce((sum, item) => sum + item.expectedTotal, 0);
      if (request.joined.some((item) => item.id === billId) || due !== request.tenders.reduce((sum, tender) => sum + tender.amount, 0)) {
        showPushToast('Pembayaran Belum Diproses', 'Total tagihan berubah. Periksa jumlahnya lalu bayar lagi.');
        return;
      }
      const settled = await settleCloudOrders({
        branchId: currentBranch.id,
        shiftId: currentShift.id,
        requestId: request.requestId,
        orders: [{ id: billId, expectedTotal: bill.total }, ...request.joined],
        tenders: request.tenders,
      });
      setOrders((current) => settled.reduce(upsertOrder, current));
      await refreshAfterPayment(currentBranch.id);
      setIsPaymentModalOpen(false);
      setActiveCheckoutOrder(null);
      setPaymentSuccessSignal({ orderId: billId, requestId: Date.now() });
      const change = tenderChange(request.tenders);
      // Tagihan yang sedang dibuka kasir tampil pertama di struk.
      const receipt = buildJointReceipt([...settled].sort((a, b) => Number(b.id === billId) - Number(a.id === billId)));
      showPushToast(
        change > 0 ? `Lunas · Kembalian Rp ${change.toLocaleString('id-ID')}` : 'Pembayaran Lunas!',
        `${settled.length > 1 ? `${settled.length} tagihan` : formatOrderLabel(receipt)} · Rp ${due.toLocaleString('id-ID')} · ${formatOrderPayment(receipt)}`,
        change > 0 ? 12000 : undefined,
      );
      if (profile.soundNotificationsEnabled !== false) playNewOrderSound(profile.soundPembayaranSukses || 'Success Chime');
      if (shouldPrint) void printOrder(receipt);
    } catch (error) {
      if (isStaleRejection(error)) {
        await Promise.allSettled([refreshActiveShift(), refreshBranchTables(), ...[billId, ...request.joined.map((item) => item.id)].map((id) => refreshOrder(id))]);
        setIsPaymentModalOpen(false);
        setActiveCheckoutOrder(null);
      }
      showPushToast('Pembayaran Gagal', error instanceof Error ? error.message : 'Cloud belum mengakui pembayaran. Silakan coba kembali.');
    } finally {
      isProcessingPaymentRef.current = false;
    }
  };

  const handleSplitOrder = async ({ order, requestId, items, customerName }: SplitBillRequest): Promise<Order | null> => {
    if (!ensureOpenShift('memisah tagihan')) return null;
    try {
      const { original, split } = await splitCloudOrder({
        branchId: currentBranch.id,
        orderId: order.id,
        requestId,
        items,
        expectedItemIds: itemIdsOf(order.items),
        customerName,
      });
      setOrders((current) => [original, split].reduce(upsertOrder, current));
      showPushToast('Tagihan Dipisah', `${formatOrderLabel(split)} Rp ${split.total.toLocaleString('id-ID')} dibuka. Sisa di ${formatOrderLabel(original)} Rp ${original.total.toLocaleString('id-ID')}.`);
      return split;
    } catch (error) {
      if (isStaleRejection(error)) await recoverFromStale(order.id);
      showPushToast('Pisah Tagihan Gagal', error instanceof Error ? error.message : 'Tagihan belum dipisah. Coba lagi.');
      return null;
    }
  };

  const processPayment = async (
    paymentMethod: PaymentMethod,
    cashPaid: number,
    shouldPrint: boolean,
    merchantDetails?: MerchantPaymentDetails,
  ) => {
    if (!activeCheckoutOrder) return;
    if (!ensureOpenShift('memproses pembayaran')) return;

    const resolvedMerchant = merchantDetails?.merchantChannel || normalizeOnlineMerchantChannel(paymentMethod);
    const effectiveGrossTotal = resolvedMerchant && merchantDetails?.merchantGrossTotal && merchantDetails.merchantGrossTotal > 0
      ? merchantDetails.merchantGrossTotal
      : (activeCheckoutOrder.total || 0);
    const effectiveCustomerName = resolvedMerchant && (!activeCheckoutOrder.customerName || activeCheckoutOrder.customerName === 'Guest')
      ? ONLINE_MERCHANT_META[resolvedMerchant].defaultCustomerName
      : (activeCheckoutOrder.customerName || 'Guest');

    const fullOrder: Order = {
      ...(activeCheckoutOrder as Order),
      customerName: effectiveCustomerName,
      type: resolvedMerchant ? 'TAKE_AWAY' : (activeCheckoutOrder.type || 'DINE_IN'),
      tableNumber: resolvedMerchant ? '' : (activeCheckoutOrder.tableNumber || ''),
      merchantChannel: resolvedMerchant,
      merchantOrderCode: resolvedMerchant
        ? (merchantDetails?.merchantOrderCode ?? activeCheckoutOrder.merchantOrderCode)
        : undefined,
      merchantGrossTotal: resolvedMerchant
        ? (merchantDetails?.merchantGrossTotal ?? activeCheckoutOrder.merchantGrossTotal)
        : undefined,
      total: effectiveGrossTotal,
      paymentMethod: resolvedMerchant || paymentMethod,
      paymentStatus: 'PAID',
      cashPaid: resolvedMerchant ? effectiveGrossTotal : cashPaid,
      change: resolvedMerchant ? 0 : Math.max(0, cashPaid - effectiveGrossTotal),
      status: activeCheckoutOrder.status || 'NEW'
    };

    let saved = fullOrder;
    if (cloudReadiness.supabase) {
      if (!isOnline) {
        showPushToast('Pembayaran Belum Diproses', 'Terminal offline. Sambungkan internet lalu coba kembali.');
        return;
      }
      try {
        if (isCloudOrderId(fullOrder.id)) {
          // payCloudOrder hanya memfinalisasi pembayaran (immutable snapshot) dan
          // TIDAK memperbarui item. Kalau order tersimpan diubah (mis. ada
          // tambahan item setelah dibuka), sinkronkan item dulu — setara menekan
          // Simpan — supaya kasir bisa langsung Bayar tanpa Simpan manual.
          const existingOrder = orders.find((order) => order.id === fullOrder.id);
          let expectedTotal = existingOrder?.total;
          if (!existingOrder || hasUnsavedOrderChanges(fullOrder, existingOrder)) {
            const synced = await submitCloudOrder({ ...fullOrder, paymentStatus: 'UNPAID' });
            expectedTotal = synced.total;
            // Bila pembayarannya gagal, percobaan berikutnya berangkat dari isi ini.
            setOrders((current) => upsertOrder(current, synced));
            setActiveCheckoutOrder((current) => current && current.id === synced.id
              ? { ...current, expectedItemIds: itemIdsOf(synced.items) }
              : current);
          }
          saved = await payCloudOrder(
            currentBranch.id,
            fullOrder.id,
            fullOrder.paymentMethod || paymentMethod,
            fullOrder.cashPaid || 0,
            currentShift.id,
            resolvedMerchant
              ? {
                  merchantChannel: resolvedMerchant,
                  merchantOrderCode: fullOrder.merchantOrderCode,
                  merchantGrossTotal: fullOrder.merchantGrossTotal,
                }
              : undefined,
            expectedTotal,
          );
        } else {
          saved = await submitCloudOrder(fullOrder);
        }
        setOrders((current) => [saved, ...current.filter((order) => order.id !== fullOrder.id && order.id !== saved.id)]);
        await refreshAfterPayment(saved.branchId);
      } catch (error) {
        if (isStaleRejection(error)) {
          await recoverFromStale(fullOrder.id);
          setIsPaymentModalOpen(false);
          setActiveCheckoutOrder(null);
        }
        showPushToast('Pembayaran Gagal', error instanceof Error ? error.message : 'Cloud belum mengakui pembayaran. Silakan coba kembali.');
        return;
      }
    } else {
      saved = DBStorage.saveOrder(fullOrder, isOnline);
      if (fullOrder.type === 'DINE_IN' && fullOrder.tableNumber && fullOrder.tableNumber !== '-') {
        DBStorage.updateTableStatus(fullOrder.tableNumber, 'DISABLED', undefined, fullOrder.branchId);
      }
      setOrders(DBStorage.getOrders());
      setRawMaterials(DBStorage.getRawMaterials());
      setTables(DBStorage.getTables());
      setCurrentShift(DBStorage.getCurrentShift());
    }
    setIsPaymentModalOpen(false);
    setActiveCheckoutOrder(null);
    setPaymentSuccessSignal({ orderId: fullOrder.id, requestId: Date.now() });

    const change = fullOrder.change || 0;
    showPushToast(
      change > 0 ? `Lunas · Kembalian Rp ${change.toLocaleString('id-ID')}` : 'Pembayaran Lunas!',
      `${formatOrderLabel(saved)} · Rp ${(saved.total || 0).toLocaleString('id-ID')} · ${formatPaymentMethodLabel(saved.paymentMethod, saved.merchantChannel)}`,
      change > 0 ? 12000 : undefined,
    );
    if (profile.soundNotificationsEnabled !== false) {
      playNewOrderSound(profile.soundPembayaranSukses || 'Success Chime');
    }

    if (shouldPrint) {
      void printOrder(saved);
    }
  };

  const printOrder = async (order: Order, isPreBill = false) => {
    // Coba pulihkan koneksi yang pernah diizinkan sebelum meminta operator
    // memilih ulang printer. Pembayaran tetap sah ketika proses cetak gagal.
    const result = await BluetoothPrinterService.printReceipt(order, profile, printerConfig);
    if (result.success) {
      if (isPreBill) showPushToast(order.paymentStatus === 'PAID' ? 'Struk Tercetak' : 'Tagihan Tercetak', `${formatOrderLabel(order)} dikirim ke printer.`);
      // Setelah bayar, pemberitahuan kembalian tidak boleh tertimpa.
      else if (!order.change) showPushToast('Struk Tercetak', `Struk ${order.orderNumber} berhasil dikirim ke printer.`);
    } else {
      showPushToast('Cetak Gagal', result.error || `Struk ${order.orderNumber} belum tercetak. Buka Setup Printer lalu coba ulang.`);
    }
  };

  const printZReport = async (shift: Shift, shiftOrders: Order[]) => {
    const result = await BluetoothPrinterService.printZReport(buildZReportData(shift, shiftOrders), profile, printerConfig);
    if (result.success) {
      showPushToast('Z-Report Tercetak', `Laporan shift ${shift.id} berhasil dikirim ke printer.`);
    } else {
      showPushToast('Cetak Z-Report Gagal', result.error || 'Shift tetap ditutup. Gunakan Reprint Z-Report dari riwayat shift.');
    }
  };

  const handlePrintPreBill = (order: Order) => {
    void printOrder(order, true);
  };

  const printKitchenTicket = async (order: Order, station?: KitchenTicketStation) => {
    const result = await BluetoothPrinterService.printKitchenTicket(order, profile, printerConfig, condimentGroups, menuItems, undefined, station);
    if (result.success) {
      showPushToast('Tiket Dapur Tercetak', `${formatOrderLabel(order)}${station ? ` · ${station.label.toLowerCase()} saja` : ''} dikirim ke printer kitchen.`);
    } else {
      showPushToast('Cetak Kitchen Gagal', result.error || 'Periksa koneksi printer kitchen lalu coba lagi.');
    }
  };

  // Kitchen Status Update
  const KITCHEN_STATUS_LABEL: Partial<Record<OrderStatus, string>> = { NEW: 'menunggu dapur', COOKING: 'sedang dimasak', READY: 'siap', COMPLETED: 'selesai' };
  const handleUpdateOrderStatus = (orderId: string, newStatus: OrderStatus, itemIds?: string[]) => {
    const found = orders.find((order) => order.id === orderId);
    const label = found ? formatOrderLabel(found, orders) : orderId;
    const branchId = currentBranch.id;
    if (!cloudReadiness.supabase) {
      const saved = DBStorage.updateOrderStatus(orderId, newStatus, itemIds);
      setOrders(DBStorage.getOrders());
      showPushToast('Status Dapur Diperbarui', `${label} ${KITCHEN_STATUS_LABEL[saved?.status || newStatus] || ''}.`);
      return;
    }
    if (!isOnline || !isCloudOrderId(orderId)) {
      showPushToast('Update Dapur Ditolak', isOnline ? 'Order belum memiliki ID cloud yang valid.' : 'Terminal sedang offline.');
      return;
    }
    setOrders((current) => current.map((order) => order.id === orderId ? applyKitchenProgress(order, newStatus, itemIds) : order));
    // Hanya order berid cloud (UUID) yang bisa di-PATCH. Perubahannya tersiar
    // realtime ke semua terminal lewat trigger database.
    void updateCloudOrderStatus(branchId, orderId, newStatus, currentShift.id, undefined, itemIds)
      .then(async (progress) => {
        const status = progress?.status || newStatus;
        const waiting = newStatus === 'COMPLETED' && status !== 'COMPLETED';
        showPushToast(waiting ? 'Bagian Ini Selesai' : 'Status Dapur Diperbarui', waiting
          ? `${label}: masih ada ${progress?.remaining || ''} item di stasiun lain.`
          : `${label} ${KITCHEN_STATUS_LABEL[status] || ''}.`);
        // Ambil ulang satu order ini saja agar status bayar, dapur, dan shift
        // langsung sama dengan server. Gagal membaca bukan berarti gagal menyimpan.
        const authoritative = await getCloudOrder(branchId, orderId).catch(() => null);
        if (authoritative) setOrders((current) => upsertOrder(current, authoritative));
      })
      .catch((error) => {
        showPushToast('Update Dapur Ditolak', error instanceof Error ? error.message : 'Status cloud belum berubah.');
        void refreshOrder(orderId, branchId);
      });
  };

  // Kasir menerima pesanan pelanggan; layar tamu berubah menjadi "diterima".
  const [acceptingOrderIds, setAcceptingOrderIds] = useState<string[]>([]);
  const acceptingOrderIdsRef = useRef(new Set<string>());
  const handleAcceptOrder = async (orderId: string, shownTotal?: number): Promise<void> => {
    if (acceptingOrderIdsRef.current.has(orderId)) return;
    const branchId = currentBranch.id;
    const apply = (saved: Order) => setOrders((current) => current.map((order) => (order.id === saved.id ? saved : order)));
    acceptingOrderIdsRef.current.add(orderId);
    setAcceptingOrderIds([...acceptingOrderIdsRef.current]);
    try {
      const local = orders.find((order) => order.id === orderId);
      if (cloudReadiness.supabase) apply(await acceptCloudOrder(branchId, orderId, shownTotal));
      else if (local) apply({ ...local, isAccepted: true });
      const remaining = incomingOrdersRef.current.filter((entry) => entry.id !== orderId);
      setIncomingOrders((current) => current.filter((entry) => entry.id !== orderId));
      // Pesanan terlama berikutnya langsung tampil, jadi antrean habis satu per satu.
      setIncomingFlash(remaining[remaining.length - 1] || null);
      showPushToast('Pesanan Diterima', local ? `${formatOrderLabel(local, orders)} · pelanggan sudah diberi tahu.` : 'Pelanggan sudah diberi tahu.');
    } catch (error) {
      showPushToast('Pesanan Belum Diterima', error instanceof Error ? error.message : 'Periksa internet lalu coba lagi.');
      if (cloudReadiness.supabase) void getCloudOrder(branchId, orderId).then((latest) => {
        if (!latest) return;
        apply(latest);
        // Tampilkan isi terbarunya supaya ketukan berikutnya memakai total yang benar.
        setIncomingOrders((current) => current.flatMap((entry) => (
          entry.id !== orderId ? [entry] : isIncomingSettled(entry, latest) ? [] : [{ ...toIncomingEntry(latest), snoozedUntil: entry.snoozedUntil }]
        )));
      }).catch(() => undefined);
    } finally {
      acceptingOrderIdsRef.current.delete(orderId);
      setAcceptingOrderIds([...acceptingOrderIdsRef.current]);
    }
  };

  // Customer Self-Order Submission from Meja QR Code
  const handleSubmitCustomerOrder = async (newOrder: Order): Promise<Order> => {
    const targetBranchId = newOrder.branchId || currentBranch.id;
    const orderToSave = { ...newOrder, branchId: targetBranchId };
    if (cloudReadiness.supabase) {
      if (!isOnline) {
        showPushToast('Self-order Belum Terkirim', 'Perangkat sedang offline. Sambungkan internet lalu kirim ulang.');
        throw new Error('Perangkat sedang offline. Sambungkan internet lalu kirim ulang.');
      }
      try {
        // Sinyal putus di tengah kirim: ulangi kiriman yang sama. Server mengenali
        // clientRequestId-nya, jadi tidak pernah menjadi dua pesanan.
        let saved: Order | undefined;
        for (let attempt = 1; !saved; attempt += 1) {
          try {
            saved = await submitCloudOrder(orderToSave);
          } catch (error) {
            if ((error as { status?: number } | null)?.status || attempt >= 3) throw error;
            await new Promise((resolve) => window.setTimeout(resolve, attempt * 1200));
          }
        }
        const submitted = saved;
        setOrders((current) => [submitted, ...current.filter((order) => order.id !== orderToSave.id && order.id !== submitted.id)]);

        // CRITICAL FIX: Don't call refreshBranchTables for public self-order URLs (no auth)
        // Refresh snapshot RINGKAS; katalog lengkap tidak perlu diunduh ulang
        // setelah setiap order berhasil.
        if (isSelfOrderUrlParam) {
          void getPublicSelfOrderStatus(targetBranchId).then((status) => {
            const availableIds = new Set(status.availableMenuIds || []);
            setTables(status.tables);
            setPublicSelfOrderShiftActive(status.isShiftActive === true);
            setCondimentGroups((groups) => applyUnavailableOptions(groups, status.unavailableOptionIds));
            setMenuItems((items) => items.map((item) => ({ ...item, isAvailable: availableIds.has(item.id) })));
          }).catch(() => undefined);
        } else {
          await refreshBranchTables(targetBranchId);
        }
        
        showPushToast('Order Baru dari HP Customer!', `Meja ${saved.tableNumber} memesan order ${saved.orderNumber}.`);
        return saved;
      } catch (error) {
        // Public self-order has no staff token. Recovery must never call the
        // authenticated branch order list, otherwise the error path creates a 401.
        if (isSelfOrderUrlParam) {
          void getPublicCatalogContext(targetBranchId).then((ctx) => {
            setTables(ctx.tables);
            setMenuItems(ctx.menuItems);
            setCondimentGroups(ctx.condimentGroups);
            setPublicSelfOrderShiftActive(ctx.isShiftActive === true);
          }).catch(() => undefined);
        } else {
          void Promise.all([
            listCloudOrders(targetBranchId).then((cloudOrders) => setOrders((current) => [
              ...current.filter((order) => order.branchId !== targetBranchId),
              ...cloudOrders,
            ])),
            refreshBranchTables(targetBranchId),
          ]).catch(() => undefined);
        }
        showPushToast('Self-order Belum Terkirim', error instanceof Error ? error.message : 'Silakan kirim ulang pesanan.');
        throw error instanceof Error ? error : new Error('Pesanan belum terkirim. Silakan coba lagi.');
      }
    }

    DBStorage.saveOrder(orderToSave, isOnline);
    DBStorage.updateTableStatus(orderToSave.tableNumber, 'OCCUPIED', orderToSave.id, targetBranchId);
    setOrders(DBStorage.getOrders());
    setTables(DBStorage.getTables());
    setRawMaterials(DBStorage.getRawMaterials());
    showPushToast('Order Baru dari HP Customer!', `Meja ${orderToSave.tableNumber} memesan order ${orderToSave.orderNumber}. Meja dikunci (RED).`);
    return orderToSave;
  };

  /** true = pesanan benar-benar dibatalkan di server. */
  const handleVoidOrder = async (orderId: string, reason: string): Promise<boolean> => {
    const found = orders.find((order) => order.id === orderId);
    const label = found ? formatOrderLabel(found, orders) : orderId;
    if (cloudReadiness.supabase) {
      if (!isOnline || !isCloudOrderId(orderId)) {
        showPushToast('Void Pesanan Gagal', 'Void membutuhkan internet dan pesanan yang sudah tersimpan.');
        return false;
      }
      try {
        await updateCloudOrderStatus(currentBranch.id, orderId, 'CANCELLED', currentShift.id, reason);
      } catch (error) {
        showPushToast('Void Pesanan Gagal', error instanceof Error ? error.message : 'Pesanan tidak dapat dibatalkan.');
        void refreshOrder(orderId);
        return false;
      }
      // Sudah batal di server; penyegaran layar yang gagal bukan kegagalan void.
      setOrders((current) => current.map((order) => order.id === orderId ? { ...order, status: 'CANCELLED' } : order));
      showPushToast('Pesanan Berhasil Divoid', `${label} dibatalkan dan stok dikembalikan.`);
      void Promise.allSettled([
        refreshOrder(orderId),
        refreshBranchTables(currentBranch.id),
        refreshBranchRawMaterials(currentBranch.id, currentBranch.name),
        refreshActiveShift(),
      ]);
      return true;
    }
    DBStorage.updateOrderStatus(orderId, 'CANCELLED');
    setOrders(DBStorage.getOrders());
    showPushToast('Pesanan Berhasil Divoid', `${label} dibatalkan pada mode demo.`);
    return true;
  };

  // Condiments Management
  // FIX11: Settings now edits a local draft and explicitly saves per group.
  // Returning the persisted group gives the editor the real cloud UUID for newly
  // created groups and prevents the old debounce/refetch cycle from moving focus.
  const handleSaveCondimentGroup = async (group: CondimentGroup): Promise<CondimentGroup> => {
    if (!cloudReadiness.supabase) {
      DBStorage.saveCondimentGroup(group);
      const saved = DBStorage.getCondimentGroups().find((item) => item.id === group.id) || group;
      setCondimentGroups(DBStorage.getCondimentGroups());
      return saved;
    }

    try {
      const saved = await saveCloudCondimentGroup(group, currentBranch.id);
      setCondimentGroups((current) => {
        const next = current.filter((item) => item.id !== group.id && item.id !== saved.id);
        const originalIndex = current.findIndex((item) => item.id === group.id);
        if (originalIndex < 0 || originalIndex >= next.length) return [...next, saved];
        next.splice(originalIndex, 0, saved);
        return next;
      });
      return saved;
    } catch (error) {
      showPushToast('Condiment Gagal Disimpan', error instanceof Error ? error.message : 'Konfigurasi condiment gagal.');
      throw error;
    }
  };

  const handleDeleteCondimentGroup = async (groupId: string): Promise<void> => {
    const group = condimentGroups.find((item) => item.id === groupId);
    if (!group) return;

    if (!cloudReadiness.supabase) {
      // Demo/local mode has no hard-delete primitive in the legacy storage adapter.
      // Remove it from the active runtime and mark the local record inactive so it
      // can no longer appear in POS/Self Order/KDS. Production cloud uses hard delete.
      DBStorage.saveCondimentGroup({ ...group, isActive: false, options: [] });
      setCondimentGroups((current) => current.filter((item) => item.id !== groupId));
      return;
    }

    try {
      await deleteCloudCondimentGroup(groupId, currentBranch.id);
      setCondimentGroups((current) => current.filter((item) => item.id !== groupId));
      showPushToast('Grup Dihapus', `${group.name} sudah dihapus dari konfigurasi transaksi baru.`);
    } catch (error) {
      showPushToast('Grup Gagal Dihapus', error instanceof Error ? error.message : 'Grup condiment tidak dapat dihapus.');
      throw error;
    }
  };

  const handleToggleGroupActive = (groupId: string, isActive: boolean) => {
    const group = condimentGroups.find((item) => item.id === groupId);
    if (group) handleSaveCondimentGroup({ ...group, isActive });
  };

  // Pintasan topping habis dari halaman kasir. Mode cloud hanya mengirim satu
  // status; menyimpan ulang seluruh grup bisa menimpa perubahan perangkat lain.
  const updateOptionAvailability = async (optionIds: string[], isAvailable: boolean, restoreAll = false): Promise<void> => {
    const branchId = currentBranch.id;
    if (!cloudReadiness.supabase) {
      setOptionsAvailability(condimentGroups, optionIds, isAvailable)
        .filter((group) => !condimentGroups.includes(group))
        .forEach((group) => DBStorage.saveCondimentGroup(group));
      setCondimentGroups(DBStorage.getCondimentGroups());
      return;
    }
    try {
      const result = await updateCloudOptionAvailability(restoreAll
        ? { branchId, action: 'RESTORE_ALL' }
        : { branchId, optionId: optionIds[0], isAvailable });
      setCondimentGroups((groups) => setOptionsAvailability(groups, result.optionIds, result.isAvailable));
    } catch (error) {
      showPushToast('Topping Gagal Diperbarui', error instanceof Error ? error.message : 'Status topping gagal disimpan.');
    }
  };

  // Tanda habis manual: berlaku walau stok otomatis dari resep masih tercatat.
  const handleToggleMenuAvailable = async (menuId: string, isAvailable: boolean): Promise<void> => {
    const apply = () => setMenuItems((items) => items.map((item) => (item.id === menuId ? { ...item, isAvailable } : item)));
    if (!cloudReadiness.supabase) {
      const target = menuItems.find((item) => item.id === menuId);
      if (target) DBStorage.saveMenuItem({ ...target, isAvailable });
      apply();
      return;
    }
    try {
      await updateCloudMenuAvailability({ branchId: currentBranch.id, menuId, isAvailable });
      apply();
    } catch (error) {
      showPushToast('Menu Gagal Diperbarui', error instanceof Error ? error.message : 'Status menu gagal disimpan.');
    }
  };

  const handleToggleOptionAvailable = (_groupId: string, optionId: string, isAvailable: boolean) =>
    updateOptionAvailability([optionId], isAvailable);

  const handleRestoreAllOptions = () => updateOptionAvailability(
    condimentGroups.flatMap((group) => group.options.filter((option) => option.isAvailable === false).map((option) => option.id)),
    true,
    true,
  );

  // Bulk Table Control for Customer Order Modal
  const handleToggleTableById = async (tableId: string, enabled: boolean): Promise<void> => {
    const target = tables.find((table) => table.id === tableId && table.branchId === currentBranch.id);
    if (!target) return;
    if (!cloudReadiness.supabase) {
      DBStorage.toggleTableSelfOrder(target.number, enabled, currentBranch.id);
      setTables(DBStorage.getTables());
      return;
    }
    if (!enabled && target.activeOrderId) {
      showPushToast('Meja Masih Memiliki Order', `Meja ${target.number} masih memiliki bill aktif. Selesaikan order terlebih dahulu.`);
      return;
    }
    try {
      const result = await updateCloudTableSession({ action: 'SET_ENABLED', branchId: currentBranch.id, tableNumber: target.number, enabled });
      if (result.table) handleTableSessionUpdated(result.table);
    } catch (error) {
      showPushToast('Meja Gagal Diperbarui', error instanceof Error ? error.message : 'Status meja gagal disimpan.');
      void refreshBranchTables(currentBranch.id).catch(() => undefined);
    }
  };

  const handleToggleAllTables = (enabled: boolean) => {
    if (!cloudReadiness.supabase) {
      const updated = tables.map((table) => {
        if (table.branchId !== currentBranch.id || table.activeOrderId) return table;
        return { ...table, isSelfOrderEnabled: enabled, status: enabled ? 'READY' as const : 'DISABLED' as const };
      });
      DBStorage.setTables(updated);
      setTables(updated);
      return;
    }
    void setAllCloudTablesEnabled(currentBranch.id, enabled)
      .then((cloudTables) => {
        setTables((existing) => {
          return [...existing.filter((table) => table.branchId !== currentBranch.id), ...cloudTables];
        });
      })
      .catch((error) => showPushToast('Meja Gagal Diperbarui', error instanceof Error ? error.message : 'Status seluruh meja gagal disimpan.'));
  };

  // Table Control
  const handleToggleTableSelfOrder = (tableNumber: string, enabled: boolean) => {
    const target = tables.find((table) => table.branchId === currentBranch.id && table.number.replace(/^0+(?=\d)/, '') === tableNumber.replace(/^0+(?=\d)/, ''));
    if (!enabled && target?.activeOrderId) {
      showPushToast('Meja Masih Memiliki Order', `Meja ${target.number} masih memiliki bill aktif. Selesaikan order terlebih dahulu.`);
      return;
    }
    if (!cloudReadiness.supabase) {
      DBStorage.toggleTableSelfOrder(tableNumber, enabled, currentBranch.id);
      setTables(DBStorage.getTables());
      return;
    }
    void updateCloudTableSession({ action: 'SET_ENABLED', branchId: currentBranch.id, tableNumber, enabled })
      .then((result) => { if (result.table) handleTableSessionUpdated(result.table); })
      .catch((error) => showPushToast('Meja Gagal Diperbarui', error instanceof Error ? error.message : 'Status meja gagal disimpan.'));
  };

  const handleTableSessionUpdated = (updatedTable: RestaurantTable) => {
    const normalizedNumber = updatedTable.number.replace(/^0+(?=\d)/, '');
    setTables((current) => {
      let matched = false;
      const next = current.map((table) => {
        const sameBranch = table.branchId === updatedTable.branchId;
        const sameNumber = table.number.replace(/^0+(?=\d)/, '') === normalizedNumber;
        if (table.id === updatedTable.id || (sameBranch && sameNumber)) {
          matched = true;
          return { ...table, ...updatedTable };
        }
        return table;
      });
      return matched ? next : [...next, updatedTable];
    });
  };

  const handleClearTableStatus = (tableNumber: string) => {
    const target = tables.find((table) => table.branchId === currentBranch.id && table.number.replace(/^0+(?=\d)/, '') === tableNumber.replace(/^0+(?=\d)/, ''));
    if (target?.activeOrderId) {
      showPushToast('Meja Belum Bisa Dikosongkan', `Meja ${target.number} masih terhubung ke bill aktif. Selesaikan/void order terlebih dahulu.`);
      return;
    }
    const nextStatus = target?.isSelfOrderEnabled ? 'READY' : 'DISABLED';
    if (!cloudReadiness.supabase) {
      DBStorage.updateTableStatus(tableNumber, nextStatus, undefined, currentBranch.id);
      setTables(DBStorage.getTables());
      return;
    }
    void updateCloudTableSession({ action: 'SET_STATUS', branchId: currentBranch.id, tableNumber, status: nextStatus })
      .then((result) => {
        if (result.table) handleTableSessionUpdated(result.table);
        showPushToast('Status Meja', `Meja ${tableNumber} di ${currentBranch.name} telah kosong.`);
      })
      .catch((error) => showPushToast('Status Meja Ditolak', error instanceof Error ? error.message : 'Status meja gagal disimpan.'));
  };

  const handleSetTableOccupied = (tableNumber: string) => {
    if (!cloudReadiness.supabase) {
      DBStorage.updateTableStatus(tableNumber, 'OCCUPIED', undefined, currentBranch.id);
      setTables(DBStorage.getTables());
      return;
    }
    void updateCloudTableSession({ action: 'SET_STATUS', branchId: currentBranch.id, tableNumber, status: 'OCCUPIED' })
      .then((result) => {
        if (result.table) handleTableSessionUpdated(result.table);
        showPushToast('Status Meja', `Meja ${tableNumber} di ${currentBranch.name} ditandai terisi.`);
      })
      .catch((error) => showPushToast('Status Meja Ditolak', error instanceof Error ? error.message : 'Status meja gagal disimpan.'));
  };

  const handleResetAllTablesToFree = () => {
    if (!cloudReadiness.supabase) {
      const updated = tables.map((table) => table.branchId === currentBranch.id && !table.activeOrderId
        ? { ...table, status: table.isSelfOrderEnabled ? 'READY' as const : 'DISABLED' as const, activeOrderId: undefined }
        : table);
      DBStorage.setTables(updated);
      setTables(updated);
      return;
    }
    void updateCloudTableSession({ action: 'RESET_ALL', branchId: currentBranch.id, tableNumber: '' })
      .then((result) => {
        const cloudTables = result.tables || [];
        setTables((existing) => [...existing.filter((table) => table.branchId !== currentBranch.id), ...cloudTables]);
        showPushToast('Reset Status Meja', `Meja tanpa bill aktif di ${currentBranch.name} telah direkonsiliasi.`);
      })
      .catch((error) => showPushToast('Reset Meja Ditolak', error instanceof Error ? error.message : 'Status meja gagal direset.'));
  };

  const handleAddNewTable = (tableNumber: string, capacity: number) => {
    if (cloudReadiness.supabase) {
      void createCloudTable(currentBranch.id, tableNumber, capacity)
        .then((created) => {
          setTables((existing) => {
            return [...existing.filter((table) => table.id !== created.id), created];
          });
          showPushToast('Meja Baru Ditambahkan', `Meja ${tableNumber} tersimpan khusus untuk ${currentBranch.name}.`);
        })
        .catch((error) => showPushToast('Meja Gagal Dibuat', error instanceof Error ? error.message : 'Meja baru gagal disimpan.'));
      return;
    }
    const created: RestaurantTable = {
      id: 'tbl-' + Date.now(),
      number: tableNumber,
      capacity,
      status: 'DISABLED',
      isSelfOrderEnabled: false,
      branchId: currentBranch.id
    };
    const updated = [...tables, created];
    DBStorage.setTables(updated);
    setTables(updated);
    showPushToast('Meja Baru Ditambahkan', `Meja ${tableNumber} (Kapasitas ${capacity} orang) berhasil dibuat.`);
  };

  const handleEnsureCustomerOrderTables = async (tableNumbers: string[]) => {
    const normalizeTableNumber = (value: string) => String(value || '').trim().replace(/^0+(?=\d)/, '');
    const requested = Array.from(new Set(tableNumbers.map(normalizeTableNumber).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' }));
    if (!requested.length) return;

    const branchTableSnapshot = tables.filter((table) => table.branchId === currentBranch.id);
    const existingNumbers = new Set(branchTableSnapshot.map((table) => normalizeTableNumber(table.number)));
    const missingNumbers = requested.filter((number) => !existingNumbers.has(number));

    if (!missingNumbers.length) {
      showPushToast('Inventori Meja Sudah Sinkron', `${branchTableSnapshot.length} meja di ${currentBranch.name} sudah mencakup seluruh daftar target.`);
      return;
    }

    const defaultCapacity = branchTableSnapshot.find((table) => Number(table.capacity) > 0)?.capacity || 4;

    if (!cloudReadiness.supabase) {
      const createdAt = Date.now();
      const additions: RestaurantTable[] = missingNumbers.map((number, index) => ({
        id: `tbl-sync-${createdAt}-${index}`,
        number,
        capacity: defaultCapacity,
        status: 'DISABLED',
        isSelfOrderEnabled: false,
        branchId: currentBranch.id,
      }));
      const updated = [...tables, ...additions];
      DBStorage.setTables(updated);
      setTables(updated);
      showPushToast('Sinkronisasi Meja Selesai', `${additions.length} meja baru dibuat NONAKTIF untuk ${currentBranch.name}.`);
      return;
    }

    let createdCount = 0;
    try {
      // Sequential creation keeps duplicate/conflict handling deterministic and
      // avoids a burst of writes when an operator pastes a long table list.
      for (const tableNumber of missingNumbers) {
        await createCloudTable(currentBranch.id, tableNumber, defaultCapacity);
        createdCount += 1;
      }
    } finally {
      // Refresh authoritative cloud rows even after a partial failure. This keeps
      // Settings and Manajemen Meja consistent with what was actually committed.
      await refreshBranchTables(currentBranch.id).catch(() => undefined);
    }

    showPushToast('Sinkronisasi Meja Selesai', `${createdCount} meja baru dibuat NONAKTIF untuk ${currentBranch.name}. Aktifkan meja yang siap digunakan dari Manajemen Meja.`);
  };

  const persistBranchOperationalConfig = async (updates: Partial<BranchOperationalConfig>) => {
    const previous = branchOperationalConfig;
    const next = { ...branchOperationalConfig, ...updates, branchId: currentBranch.id };
    setBranchOperationalConfig(next);
    setIsSelfOrderSystemEnabled(next.selfOrderEnabled);
    if (!cloudReadiness.supabase) return next;
    try {
      const saved = await saveCloudBranchOperationalConfig(next);
      setBranchOperationalConfig(saved);
      setIsSelfOrderSystemEnabled(saved.selfOrderEnabled);
      return saved;
    } catch (error) {
      setBranchOperationalConfig(previous);
      setIsSelfOrderSystemEnabled(previous.selfOrderEnabled);
      showPushToast('Konfigurasi Cabang Gagal Disimpan', error instanceof Error ? error.message : 'Pengaturan cabang gagal disimpan.');
      throw error;
    }
  };

  const saveScopedRestaurantProfile = async (nextProfile: RestaurantProfile) => {
    if (!cloudReadiness.supabase) {
      setProfile(nextProfile);
      DBStorage.saveProfile(nextProfile);
      return;
    }

    const { name, logoUrl, instagram, tiktok, isSelfOrderEnabled: _legacyGlobalSelfOrder, ...branchProfile } = nextProfile;
    await persistBranchOperationalConfig({ profileOverrides: branchProfile });

    if (['SUPER_OWNER', 'OWNER'].includes(activeUser.role)) {
      try {
        await saveCloudTenantBrand({ name, logoUrl, instagram, tiktok });
      } catch (error) {
        showPushToast('Brand Pusat Gagal Disimpan', error instanceof Error ? error.message : 'Identitas brand gagal disimpan.');
        // Keep the Settings draft dirty so the operator can retry. Branch config
        // writes are idempotent, so a retry is safer than reporting a false success.
        throw error;
      }
    }

    setProfile(nextProfile);

    // allowedSelfOrderTables is a desired inventory list, while restaurant_tables
    // remains the operational source of truth. Saving Settings performs a safe
    // create-only reconcile so a target such as 1..15 cannot silently stay at
    // only 12 database rows. Existing/occupied tables are never modified here.
    const targetNumbers = parseConfiguredTableNumbers(nextProfile.allowedSelfOrderTables);
    if (targetNumbers.length && ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)) {
      const existingNumbers = new Set(
        tables
          .filter((table) => table.branchId === currentBranch.id)
          .map((table) => normalizeConfiguredTableNumber(table.number)),
      );
      if (targetNumbers.some((number) => !existingNumbers.has(number))) {
        await handleEnsureCustomerOrderTables(targetNumbers).catch((error) => {
          showPushToast(
            'Target Meja Tersimpan, Sinkronisasi Belum Lengkap',
            error instanceof Error ? error.message : 'Sebagian meja target belum dapat dibuat di database.',
          );
        });
      }
    }
  };

  const branchOrders = orders.filter((order) => !order.branchId || order.branchId === currentBranch.id);
  // Hanya order dari shift aktif saat ini — untuk CashierView dan KitchenDisplayView
  // Order yang SUDAH DIBAYAR dianggap selesai secara operasional, walau status
  // dapurnya belum COMPLETED (dapur kerap berhenti di READY). Tanpa ini, order
  // lunas ikut terbawa ke SETIAP shift berikutnya dan muncul lagi berhari-hari
  // kemudian di daftar aktif. Order yang BELUM dibayar tetap terbawa — itu memang
  // tagihan terbuka yang harus diselesaikan.
  const shiftOrders = selectCashierShiftOrders(branchOrders, currentShift);
  const kdsOrders = selectKitchenDisplayOrders(branchOrders, currentShift);
  const branchTables = tables
    .filter((table) => table.branchId === currentBranch.id)
    .slice()
    .sort((a, b) => a.number.localeCompare(b.number, 'id', { numeric: true, sensitivity: 'base' }));
  const branchTargetTableNumbers = parseConfiguredTableNumbers(profile.allowedSelfOrderTables);
  const canManageTableInventory = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role);
  const branchRawMaterials = rawMaterials.filter((material) => material.branchId === currentBranch.id);
  // Absensi TIDAK dipisah per cabang: satu pemantauan untuk seluruh usaha,
  // di mana pun karyawan absen. (Yang dipisah per cabang: inventori, menu, penjualan.)
  const branchAttendanceRecords = attendanceRecords;

  if (isSelfOrderUrlParam && cloudReadiness.supabase && (selfOrderCatalogState.loading || selfOrderCatalogState.error)) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#fff7ed] p-5 text-center">
        <div className="relative w-full max-w-sm overflow-hidden rounded-[2rem] bg-[#17130f] p-7 text-white shadow-[0_28px_80px_rgba(124,45,18,.22)] [&_h1]:relative [&_h1]:mt-5 [&_h1]:text-xl [&_h1]:font-black [&_h1]:text-white">
          <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-orange-500/25 blur-3xl" />
          <div className={`relative mx-auto flex h-16 w-16 items-center justify-center rounded-[1.4rem] ${selfOrderCatalogState.loading ? 'bg-orange-500' : 'bg-rose-500'}`}>
            {selfOrderCatalogState.loading ? <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : <span className="text-xl font-black">!</span>}
          </div>
          <h1 className="text-lg font-extrabold text-slate-900">{selfOrderCatalogState.loading ? 'Memuat outlet…' : selfOrderCatalogState.invalidLink ? 'Link Self-order Tidak Valid' : 'Belum Tersambung'}</h1>
          <p className="relative mt-2 text-xs font-medium leading-relaxed text-white/50">
            {selfOrderCatalogState.loading ? 'Memastikan tenant dan cabang tujuan QR.' : selfOrderCatalogState.error}
          </p>
          {selfOrderCatalogState.error && !selfOrderCatalogState.invalidLink && (
            <button type="button" onClick={() => setSelfOrderCatalogAttempt((attempt) => attempt + 1)}
              className="relative mt-5 min-h-12 w-full rounded-2xl bg-orange-500 px-5 text-sm font-extrabold text-white active:scale-[0.98]">Coba lagi</button>
          )}
          {selfOrderCatalogState.loading && <div className="relative mt-6 flex justify-center gap-1.5">{[0, 1, 2].map((item) => <span key={item} className={`h-1.5 rounded-full bg-orange-400 ${item === 0 ? 'w-8 animate-pulse' : 'w-3 opacity-20'}`} />)}</div>}
        </div>
      </div>
    );
  }

  // If isolated self order tab or URL param is active, render native standalone mobile self-order
  if (isSelfOrderUrlParam) {
    const selfOrderParams = new URLSearchParams(window.location.search);
    const tableFromUrl = selfOrderParams.get('table') || '';
    const selfOrderBranch = currentBranch;
    const selfOrderTables = tables.filter((table) => table.branchId === selfOrderBranch.id);
    const selfOrderOrders = orders.filter((order) => !order.branchId || order.branchId === selfOrderBranch.id);
    return (
      <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-white">
        {/* Cashier return floating bar if logged in as cashier */}
        {!isSelfOrderUrlParam && (
          <div className="bg-white border-b border-[var(--panel-border)] px-4 py-2 flex items-center justify-between text-xs text-[var(--text-secondary)] z-50">
            <span className="font-bold text-orange-400">📱 Mode Tampilan Customer Self-Order QR</span>
            <button
              type="button"
              onClick={() => setActiveTab('pos')}
              className="bg-[var(--primary-solid)] hover:bg-[var(--primary-pressed)] text-white px-3 py-1 rounded-xl font-bold transition-all cursor-pointer"
            >
              ← Kembali ke POS Kasir
            </button>
          </div>
        )}
        <div data-self-order-scroll className="flex-1 overflow-auto">
          <Suspense fallback={<RouteFallback />}>
            <SelfOrderLandingPage
              tables={selfOrderTables}
              menuItems={effectiveMenuItems}
              profile={profile}
              condimentGroups={condimentGroups}
              isSelfOrderSystemEnabled={isSelfOrderSystemEnabled}
              orders={selfOrderOrders}
              currentBranch={selfOrderBranch}
              onSubmitCustomerOrder={handleSubmitCustomerOrder}
              initialTableNumber={tableFromUrl}
              onShowToast={showPushToast}
              isShiftActive={cloudReadiness.supabase ? publicSelfOrderShiftActive : true}
              onRefreshTables={cloudReadiness.supabase ? async () => {
                const status = await getPublicSelfOrderStatus(selfOrderBranch.id);
                setTables(status.tables);
                setPublicSelfOrderShiftActive(status.isShiftActive === true);
                setCondimentGroups((groups) => applyUnavailableOptions(groups, status.unavailableOptionIds));
                return status.tables;
              } : undefined}
            />
          </Suspense>
        </div>
      </div>
    );
  }

  if (!isSessionValidated) {
    return (
      <div className="flex h-screen h-[100dvh] w-full items-center justify-center bg-[#F5F5F4]">
        <RouteFallback />
      </div>
    );
  }

  const handleSuccessfulLogin = (
    user: { id: string; name: string | null; role: string | null; tenantId?: string | null; branchId?: string; branchIds?: string[]; permissions?: Record<string, boolean> },
    selectedBranch: Branch,
    mode: 'SYSTEM' | 'ATTENDANCE',
  ) => {
    const canonicalBranchId = normalizeBranchId(user.branchId || selectedBranch.id);
    const canonicalBranch = branches.find((branch) =>
      branch.id === canonicalBranchId || branch.code === selectedBranch.code
    ) || { ...selectedBranch, id: canonicalBranchId };
    const userAccount: UserAccount = {
      id: user.id,
      name: user.name || 'Staff',
      pin: '',
      role: (user.role as UserAccount['role']) || 'KASIR',
      branchIds: user.branchIds?.length ? user.branchIds.map(normalizeBranchId) : [canonicalBranch.id],
      permissions: user.permissions || {},
      isActive: true,
    };

    setIsTerminalUnlocked(true);
    setIsPinModalOpen(false);
    sessionStorage.setItem(TERMINAL_SESSION_KEY, 'unlocked');
    sessionStorage.setItem(TERMINAL_BRANCH_KEY, canonicalBranch.id);
    sessionStorage.setItem(TERMINAL_MODE_KEY, mode);
    setActiveUser(userAccount);
    if (!cloudReadiness.supabase) DBStorage.setActiveUser(userAccount);
    setCurrentBranch(canonicalBranch);

    if (mode === 'ATTENDANCE') {
      if (userAccount.role === 'OWNER' || userAccount.role === 'SUPER_OWNER') {
        showPushToast('Absensi Tidak Diperlukan', 'Akun Owner mengelola operasional dan tidak termasuk staff absensi/payroll.');
        void logoutTerminal();
        return;
      }
      setIsAttendanceMode(true);
      showPushToast('Identitas Terverifikasi', `${userAccount.name} dapat melanjutkan presensi.`);
      return;
    }

    const baseRule = accessControl.find((item) => item.role === userAccount.role);
    const rule = baseRule ? { ...baseRule, ...(userAccount.permissions || {}) } : undefined;
    if (!rule) {
      void logoutTerminal();
      showPushToast('Akses Belum Diatur', `Role ${userAccount.role} belum memiliki matriks akses.`);
      return;
    }
    const destination = getDefaultAccessDestination(rule, userAccount.role);
    if (!destination.tab) {
      void logoutTerminal();
      showPushToast('Akses Ditolak', `Role ${userAccount.role} belum diberi akses ke modul apa pun.`);
      return;
    }
    setSystemPortal(destination.portal);
    setActiveTab(destination.tab);
    showPushToast('Akses Berhasil', `${userAccount.name} masuk sebagai ${userAccount.role}. Hak menu diterapkan otomatis.`);
  };

  // Owner accounts manage the operation but are not operational attendance/payroll staff.
  // Keep the full staff list for Settings/access management and use this derived list
  // only in workforce modules.
  // JANGAN pakai hook di sini: blok ini berada setelah return bersyarat
  // (mode self-order), sehingga hook baru merusak urutan hook React (#310).
  // Layar absen sudah kebal terhadap array baru lewat ref di AttendanceView.
  const operationalStaffAccounts = staffAccounts.filter(
    (staff) => staff.role !== 'OWNER' && staff.role !== 'SUPER_OWNER',
  );

  // Authentication is a separate entry portal. The protected POS shell is not
  // mounted until a terminal session has been established.
  if (!isTerminalUnlocked || isPinModalOpen) {
    return (
      <PinAuthModal
        isOpen
        onClose={() => undefined}
        canClose={false}
        onSuccessLogin={handleSuccessfulLogin}
        branches={branches}
        currentBranch={currentBranch}
        onSelectBranch={setCurrentBranch}
      />
    );
  }

  // Attendance kiosks intentionally run outside the administrative/POS shell.
  if (isAttendanceTerminal) {
    return (
      // Tinggi dikunci ke layar supaya AttendanceView menjadi area scroll yang
      // sebenarnya; tanpa ini wadah overscroll-contain menelan gesture scroll HP.
      <div className="flex h-[100dvh] flex-col overflow-hidden bg-[var(--canvas-bg)] text-[var(--text-primary)]">
        <div className="flex h-16 shrink-0 items-center justify-between border-b border-[#E2E2E2] bg-white px-5">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[var(--primary-hover)]">Terminal absensi</p>
            <p className="text-sm font-bold">{currentBranch.name}</p>
          </div>
          <button type="button" onClick={() => void logoutTerminal()} className="rounded-xl border border-[#E2E2E2] bg-white px-4 py-2 text-xs font-bold hover:bg-[#F5F5F5]">
            Selesai & logout
          </button>
        </div>
        <AttendanceView
          attendanceRecords={branchAttendanceRecords}
          onSaveAttendance={async (record) => {
            // PIN cloud harus menghasilkan sesi Supabase Auth penuh. Presensi cloud
            // tidak pernah dialihkan ke penyimpanan browser agar tidak hilang,
            // terduplikasi, atau hanya tercatat pada satu perangkat.
            if (cloudReadiness.supabase) {
              try {
                const saved = await saveCloudAttendance(record);
                setAttendanceRecords((current) => [...current, saved]);
              } catch (error) {
                // Sesi kedaluwarsa mengunci terminal; gangguan lain tetap dapat dicoba ulang.
                if (error instanceof AttendanceSessionError) {
                  window.setTimeout(() => void logoutTerminal(), 300);
                }
                throw error;
              }
            } else {
              DBStorage.saveAttendance(record);
              setAttendanceRecords(DBStorage.getAttendanceRecords());
            }
            // Beri waktu staf membaca layar "berhasil" sebelum terminal terkunci.
            window.setTimeout(() => {
              void logoutTerminal();
            }, 2_500);
          }}
          activeUser={activeUser}
          staffAccounts={operationalStaffAccounts}
          profile={profile}
          currentBranch={currentBranch}
          terminalMode
          configReady={isAttendanceConfigReady}
          onShowToast={showPushToast}
        />
      </div>
    );
  }

  const accessibleBranches = activeUser.branchIds?.length
    ? branches.filter((branch) => activeUser.branchIds?.includes(branch.id))
    : [currentBranch];

  // Lonceng HR (izin, kasbon, tukar shift) hanya untuk peninjau HR. Karyawan
  // biasa melihat kabar keputusan pengajuannya di tab Absensi saja, supaya
  // lonceng di layar kasir khusus untuk pesanan pelanggan.
  const isHrReviewer = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role);
  const showHrBell = isHrReviewer || activeTab === 'attendance';
  const hrBellNode = showHrBell ? (
    <HrNotificationBell
      userId={activeUser.id}
      enabled={cloudReadiness.supabase && isCloudUuid(activeUser.id)}
      receivesRequests={isHrReviewer}
      onOpen={(target) => {
        setActiveTab(target === 'PAYROLL' && isHrReviewer ? 'payroll' : 'attendance');
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('hr:open-tab', { detail: target })), 350);
      }}
    />
  ) : null;
  const openIncomingOrder = (entry: IncomingOrderEntry) => {
    setIncomingOrders((current) => current.map((row) => (row.id === entry.id ? { ...row, snoozedUntil: Date.now() + 60_000 } : row)));
    stopNativeOrderAlert();
    setIncomingFlash(null);
    setSystemPortal('KASIR');
    setActiveTab('pos');
    window.setTimeout(() => window.dispatchEvent(new CustomEvent('pos:open-order', { detail: entry.id })), 300);
  };
  const hrNotificationBell = (
    <div className="flex items-center gap-2">
      {!isAttendanceTerminal && (
        <TableServiceBell
          branchId={currentBranch.id}
          enabled={cloudReadiness.supabase && isTerminalUnlocked && systemPortal === 'KASIR' && isCloudUuid(currentBranch.id)}
          onShowToast={showPushToast}
        />
      )}
      {!isAttendanceTerminal && (
        <IncomingOrderBell
          entries={incomingOrders}
          flash={incomingFlash ? incomingOrders.find((entry) => entry.id === incomingFlash.id) || null : null}
          acceptingIds={acceptingOrderIds}
          onAccept={(entry) => void handleAcceptOrder(entry.id, entry.total)}
          onOpenOrder={openIncomingOrder}
          onDismissFlash={() => setIncomingFlash(null)}
        />
      )}
      {hrBellNode}
    </div>
  );

  return (
    <div className="app-shell flex h-screen h-[100dvh] w-full overflow-hidden font-sans antialiased">
      <PWAUpdatePrompt />
      {/* Suara notifikasi hanya relevan di portal kasir/KDS; jangan menutupi
          dashboard/konfigurasi owner dengan pill yang berkedip terus. */}
      <AudioUnlockPill enabled={profile.soundNotificationsEnabled !== false && systemPortal === 'KASIR'} />
      {toastNotification && (
        // Ditaruh di tengah bawah: tombol aksi kasir ada di sisi bawah layar,
        // notifikasi di pojok atas terlalu jauh dari pandangan dan terlewat.
        <div
          role="status"
          aria-live="polite"
          className="animate-fadeIn fixed bottom-6 left-1/2 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-2xl border border-[var(--panel-border)] bg-white py-3 pl-3 pr-5 text-[var(--text-primary)] shadow-[0_18px_48px_rgba(26,23,20,0.16)]"
        >
          <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${toastNotification.failed ? 'bg-rose-600' : 'bg-[var(--primary)]'}`}>
            {toastNotification.failed ? <AlertTriangle className="w-4 h-4 text-white" /> : <CheckCircle2 className="w-4 h-4 text-white" />}
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-bold text-[var(--text-primary)]">{toastNotification.title}</p>
            <p className="text-[12px] font-medium text-[var(--text-secondary)]">{toastNotification.message}</p>
          </div>
        </div>
      )}

      {/* Main Sidebar */}
      <Sidebar
        systemPortal={systemPortal}
        onSwitchPortal={handleSwitchPortal}
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        activeUser={activeUser}
        onLogout={() => void logoutTerminal()}
        pendingSyncCount={pendingSyncCount}
        accessRule={activeAccessRule}
        menuOpen={isQuickAccessMenuOpen}
        onMenuOpenChange={setIsQuickAccessMenuOpen}
        suspended={isPaymentModalOpen || isQuickTableModalOpen || isQrPrintOpen || isPrinterModalOpen || isTableManagementOpen || isSelfOrderModalOpen}
      />

      {/* Main App Canvas */}
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        {/*
          The owner portal uses dedicated page banners inside each screen.
          Reusing the cashier utility header here creates duplicated chrome and
          a misleading "Terminal POS" strip above owner content.
        */}
        {(systemPortal === 'OWNER' || (systemPortal === 'KASIR' && activeTab !== 'pos')) && (
          <HeaderBar
            systemPortal={systemPortal}
            onSwitchPortal={handleSwitchPortal}
            activeTab={activeTab}
            branches={accessibleBranches}
            currentBranch={currentBranch}
            onSelectBranch={setCurrentBranch}
            printerConfig={printerConfig}
            onOpenPrinterSetup={() => setIsPrinterModalOpen(true)}
            onToggleAutoPrintKitchen={handleToggleAutoPrintKitchen}
            onOpenCustomerSelfOrder={() => {
              setSelectedSelfOrderTable('');
              setIsSelfOrderModalOpen(true);
            }}
            onOpenTableManagement={() => openTableManagement('TABLES')}
            soldOutCount={soldOutCount}
            onOpenTableModal={() => setIsQuickTableModalOpen(true)}
            tables={branchTables}
            orders={branchOrders}
            isOnline={isOnline}
            pendingSyncCount={pendingSyncCount}
            onManualSync={handleManualSync}
            activeUser={activeUser}
            searchTerm={searchTerm}
            setSearchTerm={setSearchTerm}
            onToggleQuickAccess={() => setIsQuickAccessMenuOpen((open) => !open)}
            rightSlot={hrNotificationBell}
          />
        )}

        {/* Dynamic View Router — transisi masuk 60fps halus setiap pindah menu */}
        <main id="app-main-view" className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <div key={activeTab} className="app-view-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense fallback={<RouteFallback />}>
          {activeTab === 'pos' && (
            <CashierView
              headerElement={
                <HeaderBar
                  systemPortal={systemPortal}
                  onSwitchPortal={handleSwitchPortal}
                  activeTab={activeTab}
                  branches={accessibleBranches}
                  currentBranch={currentBranch}
                  onSelectBranch={setCurrentBranch}
                  printerConfig={printerConfig}
                  onOpenPrinterSetup={() => setIsPrinterModalOpen(true)}
                  onToggleAutoPrintKitchen={handleToggleAutoPrintKitchen}
                  onOpenCustomerSelfOrder={() => {
                    setSelectedSelfOrderTable('');
                    setIsSelfOrderModalOpen(true);
                  }}
                  onOpenTableManagement={() => openTableManagement('TABLES')}
                  soldOutCount={soldOutCount}
                  onOpenTableModal={() => setIsQuickTableModalOpen(true)}
                  tables={branchTables}
                  orders={branchOrders}
                  isOnline={isOnline}
                  pendingSyncCount={pendingSyncCount}
                  onManualSync={handleManualSync}
                  activeUser={activeUser}
                  searchTerm={searchTerm}
                  setSearchTerm={setSearchTerm}
                  onToggleQuickAccess={() => setIsQuickAccessMenuOpen((open) => !open)}
                  rightSlot={hrNotificationBell}
                />
              }
              menuItems={effectiveMenuItems}
              orders={shiftOrders}
              tables={branchTables}
              activeUser={activeUser}
              currentBranch={currentBranch}
              currentShift={currentShift}
              isShiftStatusLoading={isShiftStatusLoading}
              searchTerm={searchTerm}
              condimentGroups={condimentGroups}
              onOpenCheckoutModal={handleOpenCheckoutModal}
              // Daftar nama BAKU untuk diskon Staff Eating. Diurut dan di-dedupe
              // supaya satu orang tidak pernah muncul dua kali dengan ejaan beda.
              staffNames={Array.from(new Set(
                staffAccounts
                  .filter((account) => account.isActive !== false && (account.branchIds || []).includes(currentBranch.id))
                  .map((account) => (account.name || '').trim())
                  .filter(Boolean),
              )).sort((a, b) => a.localeCompare(b, 'id'))}
              onSaveHoldOrder={handleSaveHoldOrder}
              onVoidOrder={handleVoidOrder}
              onAcceptOrder={(order) => void handleAcceptOrder(order.id, order.total)}
              acceptingOrderIds={acceptingOrderIds}
              onSplitOrder={cloudReadiness.supabase ? handleSplitOrder : undefined}
              onPrintPreBill={handlePrintPreBill}
              onSelectExistingOrderToEdit={(ord) => {
                showPushToast('Order Dimuat', `Order ${formatOrderLabel(ord)} dibuka di Kasir.`);
              }}
              onOpenTableModal={() => setIsQuickTableModalOpen(true)}
              onOpenMenuAvailability={() => openTableManagement('MENU')}
              onOpenShiftTab={() => handleTabChange('shift')}
              confirmBeforeSaveOrder={profile.confirmBeforeSaveOrder === true}
              confirmBeforePayment={profile.confirmBeforePayment === true}
              taxEnabled={profile.isTaxEnabled === true}
              taxRatePercent={profile.taxRatePercent || 0}
              manualDiscountEnabled={profile.isManualDiscountEnabled !== false && activeAccessRule?.canGiveDiscount !== false}
              tableSelectionRequest={tableSelectionRequest || undefined}
              paymentSuccessSignal={paymentSuccessSignal || undefined}
            />
          )}

          {activeTab === 'kds' && (
            <KitchenDisplayView
              orders={kdsOrders}
              condimentGroups={condimentGroups}
              menuItems={effectiveMenuItems}
              categoryOrder={profile.kdsCategoryOrder}
              runningText={profile.runningText}
              outletName={currentBranch.name}
              connectionState={orderSyncHealth.connectionState}
              currentShiftId={currentShift.id}
              currentShiftStartedAt={currentShift.startTime}
              soundEnabledByDefault={profile.soundNotificationsEnabled !== false}
              newOrderSound={profile.soundOrderBaru}
              selfOrderSound={profile.soundCustomerOrder}
              overdueMinutes={profile.orderTimeLimitMinutes || 5}
              onUpdateOrderStatus={handleUpdateOrderStatus}
              onPrintKitchenTicket={(ord, station) => void printKitchenTicket(ord, station)}
            />
          )}

          {activeTab === 'superowner' && (
            <SuperOwnerDashboardView
              branches={branches.filter((branch) => ownerMonitorData.branchIds.includes(branch.id))}
              orders={ownerMonitorData.orders}
              tables={ownerMonitorData.tables}
              rawMaterials={ownerMonitorData.rawMaterials}
              currentBranch={currentBranch}
              onSelectBranch={setCurrentBranch}
              onAddBranch={handleAddBranch}
              onNavigateTab={handleTabChange}
              onShowToast={showPushToast}
            />
          )}

          {activeTab === 'blueprint' && (
            <BlueprintArchitectureView
              profile={profile}
              onSaveProfile={saveScopedRestaurantProfile}
              tables={branchTables}
              branches={accessibleBranches}
              currentBranch={currentBranch}
              onSelectBranch={(branch) => {
                setCurrentBranch(branch);
                showPushToast('Outlet Terpilih', `Konfigurasi beralih ke cabang ${branch.name}`);
              }}
              onAddBranch={handleAddBranch}
              printerConfig={printerConfig}
              onUpdatePrinterConfig={(cfg) => {
                saveDevicePrinterConfig(cfg);
                setPrinterConfig(cfg);
              }}
              menuItems={menuItems}
              onNavigateTab={handleTabChange}
              onShowToast={showPushToast}
            />
          )}

          {activeTab === 'tables' && (
            <TableManagementView
              tables={branchTables}
              orders={branchOrders}
              branchId={currentBranch.id}
              branchCode={currentBranch.code}
              publicOrderSlug={branchOperationalConfig.publicOrderSlug}
              tenantId={branchOperationalConfig.tenantId}
              branchName={currentBranch.name}
              selfOrderBaseUrl={branchOperationalConfig.selfOrderBaseUrl}
              onSelfOrderBaseUrlChange={async (selfOrderBaseUrl) => {
                await persistBranchOperationalConfig({ selfOrderBaseUrl });
              }}
              onToggleTable={handleToggleTableById}
              onDisableAllTables={() => handleToggleAllTables(false)}
              onOpenCustomerSelfOrderModal={(tblNum) => {
                setSelectedSelfOrderTable(tblNum);
                setIsSelfOrderModalOpen(true);
              }}
              onOpenQrPrint={() => setIsQrPrintOpen(true)}
            />
          )}

          {activeTab === 'selforder' && (
            <div className="ui-surface flex-1 overflow-y-auto p-5">
              <div className="mx-auto mb-4 flex max-w-5xl items-center justify-between rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] px-5 py-4 shadow-sm">
                <div>
                  <h2 className="text-base font-bold text-[var(--text-primary)]">Pratinjau Landing Self-Order</h2>
                  <p className="mt-0.5 text-[11px] font-medium text-[#8E8882]">Pratinjau admin tetap berada di portal Owner. Halaman pelanggan dibuka terpisah.</p>
                </div>
                <button
                  type="button"
                  onClick={() => window.open(buildBranchSelfOrderUrl(branchOperationalConfig.selfOrderBaseUrl || window.location.origin, currentBranch.id, branchOperationalConfig.tenantId, currentBranch.code, branchOperationalConfig.publicOrderSlug), '_blank', 'noopener,noreferrer')}
                  className="rounded-xl bg-[var(--primary)] px-4 py-2 text-[11px] font-bold text-white hover:bg-[var(--primary-hover)]"
                >
                  Buka Halaman Publik
                </button>
              </div>
              <div className="theme-self-order mx-auto h-[720px] w-full max-w-sm overflow-hidden rounded-2xl border-[8px] border-[var(--panel-border-strong)] bg-white shadow-xl">
                <div className="h-full overflow-y-auto">
              <SelfOrderLandingPage
                tables={branchTables}
                menuItems={effectiveMenuItems}
                    profile={profile}
                    condimentGroups={condimentGroups}
                    isSelfOrderSystemEnabled={isSelfOrderSystemEnabled}
                    orders={branchOrders}
                    currentBranch={currentBranch}
                    onSubmitCustomerOrder={handleSubmitCustomerOrder}
                    initialTableNumber="1"
                    onShowToast={showPushToast}
                    isShiftActive={currentShift?.status === 'OPEN'}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'shift' && (
            <ShiftMonitorView
              currentShift={currentShift}
              orders={branchOrders}
              expenseRecords={expenseRecords.filter((r) => r.shiftId === currentShift.id)}
              shiftHistory={shiftHistory}
              activeUser={activeUser}
              onShowToast={showPushToast}
              onLoadShiftOrders={async (shift) => {
                if (!cloudReadiness.supabase) {
                  return branchOrders.filter((order) => order.paidShiftId === shift.id || order.completedShiftId === shift.id);
                }
                return listCloudOrdersForShiftAudit(currentBranch.id, shift.id);
              }}
              onReprintZReport={async (shift) => {
                // Shift lama tidak ada di layar kasir; tanpa rincian ini QRIS/debit tercetak nol.
                const shiftOrdersToPrint = cloudReadiness.supabase
                  ? await listCloudOrdersForShiftAudit(currentBranch.id, shift.id).catch(() => null)
                  : branchOrders;
                if (!shiftOrdersToPrint) {
                  showPushToast('Cetak Z-Report Gagal', 'Rincian shift belum bisa dimuat. Periksa internet lalu coba lagi.');
                  return;
                }
                await printZReport(shift, shiftOrdersToPrint);
              }}
              onAddExpenseIncome={(rec) => {
                if (!cloudReadiness.supabase) {
                  DBStorage.addExpenseOrIncome(rec);
                  setExpenseRecords(DBStorage.getExpenseRecords());
                  setCurrentShift(DBStorage.getCurrentShift());
                  return;
                }
                void saveCloudExpenseRecord(currentBranch.id, rec)
                  .then((saved) => {
                    setExpenseRecords((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
                    void refreshActiveShift().catch(() => undefined);
                  })
                  .catch((error) => showPushToast('Catatan Kas Gagal Disimpan', error instanceof Error ? error.message : 'Pengeluaran/pemasukan gagal disimpan.'));
              }}
              onRefreshShift={async () => {
                if (!cloudReadiness.supabase) {
                  setCurrentShift(DBStorage.getCurrentShift(currentBranch.id));
                  return;
                }
                await refreshActiveShift();
              }}
              onCloseShift={async (notes, actualCash, expectedCash, shouldPrintZReport) => {
                // Snapshot shift and all data BEFORE any async operation
                const shiftBeingClosed = { ...currentShift };
                const ordersForShift = getPaidOrdersForShift(orders, shiftBeingClosed.id);

                // Selalu hitung ulang dari order yang termuat supaya angka tutup
                // shift (riwayat lokal + Z-Report) SAMA dengan Laporan — bukan
                // snapshot currentShift yang bisa tertinggal (stale). Snapshot
                // hanya dipertahankan bila order tak termuat (ordersForShift kosong).
                // Pakai o.total, konsisten dengan buildZReportData & AnalyticsExportView.
                if (ordersForShift.length > 0) {
                  const grab = ordersForShift.filter((o) => resolveOrderMerchantChannel(o) === 'GRABFOOD').reduce((s, o) => s + o.total, 0);
                  const shopee = ordersForShift.filter((o) => resolveOrderMerchantChannel(o) === 'SHOPEEFOOD').reduce((s, o) => s + o.total, 0);
                  const gofood = ordersForShift.filter((o) => resolveOrderMerchantChannel(o) === 'GOFOOD').reduce((s, o) => s + o.total, 0);
                  const merchantTotal = grab + shopee + gofood;
                  const posTotal = ordersForShift.filter((o) => !isOnlineMerchantOrder(o)).reduce((s, o) => s + o.total, 0);
                  shiftBeingClosed.grossOmset = posTotal + merchantTotal;
                  shiftBeingClosed.posOmset = posTotal;
                  shiftBeingClosed.cashSales = ordersForShift.reduce((s, o) => s + paidByMethod(o, 'CASH'), 0);
                  shiftBeingClosed.nonCashSales = ordersForShift.reduce((s, o) => s + paidNonCash(o), 0);
                  shiftBeingClosed.merchantOmset = merchantTotal;
                  shiftBeingClosed.merchantBreakdown = { GRABFOOD: grab, SHOPEEFOOD: shopee, GOFOOD: gofood };
                }

                // Recalculate expense/income from records if shift object shows 0
                const expForShift = expenseRecords.filter((r) => r.shiftId === shiftBeingClosed.id);
                if (expForShift.length > 0 && shiftBeingClosed.totalExpense === 0 && shiftBeingClosed.totalIncome === 0) {
                  shiftBeingClosed.totalExpense = expForShift.filter((r) => r.type === 'EXPENSE').reduce((s, r) => s + r.amount, 0);
                  shiftBeingClosed.totalIncome = expForShift.filter((r) => r.type === 'INCOME').reduce((s, r) => s + r.amount, 0);
                }

                // Block cloud sync during close window to prevent race condition
                isClosingShiftRef.current = true;
                let serverClose: Awaited<ReturnType<typeof closeCloudShift>> | null = null;
                try {
                  if (cloudReadiness.supabase) {
                    serverClose = await closeCloudShift({
                      branchId: currentBranch.id,
                      shiftId: shiftBeingClosed.id,
                      notes,
                      actualCash,
                      expectedCash,
                      varianceAmount: actualCash - expectedCash,
                    });
                  }
                  const closed = cloudReadiness.supabase
                    ? {
                      ...shiftBeingClosed,
                      status: 'CLOSED' as const,
                      endTime: new Date().toISOString(),
                      notes,
                      // Angka dari SERVER: itulah yang tersimpan dan yang dilihat pemilik.
                      // Hitungan lokal bisa berbeda dan membuat struk Z-Report berselisih dengan buku.
                      actualCash: serverClose?.actualCash ?? actualCash,
                      expectedCash: serverClose?.expectedCash ?? expectedCash,
                      varianceAmount: serverClose?.varianceAmount ?? (actualCash - expectedCash),
                    }
                    : DBStorage.closeShift(notes, shiftBeingClosed);
                  setShiftHistory((current) => [closed, ...current.filter((shift) => shift.id !== closed.id)]);
                  setCurrentShift(closed);

                  if (!cloudReadiness.supabase) {
                    DBStorage.clearAllOrders();
                    setOrders([]);
                    setExpenseRecords([]);
                  }

                  showPushToast('Shift Ditutup', 'Shift telah ditutup. Riwayat & laporan tersimpan.');
                  if (shouldPrintZReport) await printZReport(closed, orders);
                } catch (error) {
                  showPushToast(
                    'Shift Belum Ditutup',
                    error instanceof Error ? error.message : 'Server belum mengonfirmasi penutupan shift.',
                  );
                  throw error;
                } finally {
                  // Release the closing lock after a safe delay so any lingering realtime
                  // events from the close operation are suppressed
                  window.setTimeout(() => {
                    isClosingShiftRef.current = false;
                  }, 3000);
                }
              }}
              onOpenNewShift={async (name, role, cash) => {
                const matchingStaff = staffAccounts.find((staff) => staff.name === name);
                try {
                  let nextShift: Shift;
                  if (cloudReadiness.supabase) {
                    const res = await openCloudShift({
                      branchId: currentBranch.id,
                      staffId: matchingStaff?.id,
                      staffName: name,
                      staffRole: role,
                      initialCash: cash,
                    });
                    nextShift = res.shift;
                    showPushToast(
                      res.alreadyOpen ? 'Shift Sudah Aktif' : 'Shift Baru Dibuka',
                      res.alreadyOpen
                        ? `Terhubung ke shift aktif ${res.shift.staffName} pada outlet ${currentBranch.name}.`
                        : `Shift kasir aktif untuk ${res.shift.staffName} (Modal Awal: Rp ${cash.toLocaleString('id-ID')}).`,
                    );
                  } else {
                    nextShift = DBStorage.openNewShift(
                      name,
                      role,
                      cash,
                      currentBranch,
                      matchingStaff?.id,
                      matchingStaff?.shiftStart,
                      matchingStaff?.shiftEnd,
                    );
                    showPushToast('Shift Baru Dibuka', `Shift kasir aktif untuk ${name}.`);
                  }
                  setCurrentShift(nextShift);
                  if (!cloudReadiness.supabase && orders.length > 0) {
                    DBStorage.clearAllOrders();
                    setOrders([]);
                  }
                  if (cloudReadiness.supabase) {
                    const records = await listCloudExpenseRecords(currentBranch.id, nextShift.id);
                    setExpenseRecords(records);
                  } else {
                    setExpenseRecords(DBStorage.getExpenseRecords().filter((record) => record.shiftId === nextShift.id));
                  }
                } catch (error) {
                  showPushToast(
                    'Shift Belum Dibuka',
                    error instanceof Error ? error.message : 'Server belum mengonfirmasi pembukaan shift.',
                  );
                  throw error;
                }
              }}
            />
          )}

          {activeTab === 'attendance' && (
            <AttendanceView
              attendanceRecords={branchAttendanceRecords}
              onSaveAttendance={async (rec) => {
                if (cloudReadiness.supabase) {
                  const saved = await saveCloudAttendance(rec);
                  setAttendanceRecords((current) => [...current, saved]);
                } else {
                  DBStorage.saveAttendance(rec);
                  setAttendanceRecords(DBStorage.getAttendanceRecords());
                }
              }}
              activeUser={activeUser}
              staffAccounts={operationalStaffAccounts}
              profile={profile}
              currentBranch={currentBranch}
              onShowToast={showPushToast}
            />
          )}

          {activeTab === 'payroll' && (
            <div className="ui-surface min-h-0 flex-1 overflow-y-auto overscroll-y-contain bg-slate-50/60 px-3 py-3 pb-12 md:px-6 md:py-5">
              <div className="mx-auto max-w-[1440px] space-y-4">
                <div className="flex flex-col gap-3 rounded-2xl border border-[var(--panel-border)] bg-white px-4 py-3.5 shadow-xs sm:flex-row sm:items-center sm:justify-between md:px-5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--primary)] text-white shadow-xs">
                      <WalletCards className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 className="text-lg font-black tracking-tight text-[var(--text-primary)] md:text-xl">SDM, Absensi & Payroll</h1>
                        <span className="rounded-full border border-[var(--primary-border)] bg-[var(--primary-soft)] px-2.5 py-0.5 text-[10px] font-extrabold text-[var(--primary-text)]">
                          {currentBranch.code} · {currentBranch.name}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] font-semibold text-[var(--text-tertiary)]">
                        Pusat terpadu penggajian, presensi live, pengaturan karyawan & shift, izin/kasbon, penalti, dan KPI budaya kerja.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Sticky Navigation Bar — tetap terlihat saat scroll panjang di matriks / daftar karyawan */}
                <div className="sticky top-0 z-30 -mx-1 rounded-2xl border border-[var(--panel-border)] bg-white/95 p-1.5 shadow-sm backdrop-blur-md sm:mx-0">
                  <div className="flex items-center gap-1 overflow-x-auto scrollbar-none">
                    {([
                      { id: 'PAYROLL', label: 'Payroll & Jurnal', icon: WalletCards },
                      { id: 'ATTENDANCE', label: 'Absensi & Matriks', icon: CalendarDays },
                      { id: 'STAFF_SETTINGS', label: 'Karyawan & Shift', icon: Users },
                      { id: 'SCHEDULE', label: 'Jadwal Shift', icon: CalendarClock },
                      { id: 'LEAVE', label: 'Izin & Kasbon', icon: FileCheck2 },
                      { id: 'DISCIPLINE', label: 'KPI, Budaya & Penalti', icon: Award },
                    ] as const).map((item) => {
                      const TabIcon = item.icon;
                      const active = payrollHubTab === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setPayrollHubTab(item.id)}
                          className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-[11px] font-extrabold transition-all cursor-pointer ${
                            active
                              ? 'bg-[var(--primary)] text-white shadow-xs'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <TabIcon className="h-3.5 w-3.5 shrink-0" />
                          <span className="whitespace-nowrap">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div key={payrollHubTab} className="app-view-enter">
                {payrollHubTab === 'ATTENDANCE' ? (
                  <AttendanceView
                    embedded
                    attendanceRecords={branchAttendanceRecords}
                    onSaveAttendance={async (rec) => {
                      if (cloudReadiness.supabase) {
                        const saved = await saveCloudAttendance(rec);
                        setAttendanceRecords((current) => [...current, saved]);
                      } else {
                        DBStorage.saveAttendance(rec);
                        setAttendanceRecords(DBStorage.getAttendanceRecords());
                      }
                    }}
                    activeUser={activeUser}
                    staffAccounts={operationalStaffAccounts}
                    profile={profile}
                    currentBranch={currentBranch}
                    onShowToast={showPushToast}
                  />
                ) : payrollHubTab === 'STAFF_SETTINGS' ? (
                  <SettingsView
                    embeddedStaffOnly
                    profile={profile}
                    onSaveProfile={saveScopedRestaurantProfile}
                    staffAccounts={staffAccounts}
                    branches={accessibleBranches}
                    currentBranch={currentBranch}
                    activeUserRole={activeUser.role}
                    activeUserId={activeUser.id}
                    onSaveStaff={saveStaff}
                    onDeleteStaff={removeStaff}
                    accessControl={accessControl}
                    onSaveAccessControl={saveAccessRules}
                    condimentGroups={condimentGroups}
                    menuItems={menuItems}
                    onSaveCondimentGroup={handleSaveCondimentGroup}
                    onDeleteCondimentGroup={handleDeleteCondimentGroup}
                    onToggleGroupActive={handleToggleGroupActive}
                    onToggleOptionAvailable={handleToggleOptionAvailable}
                    tables={branchTables}
                    onToggleTableSelfOrder={handleToggleTableById}
                    onToggleAllTables={handleToggleAllTables}
                    onEnsureTables={handleEnsureCustomerOrderTables}
                    cloudMode={cloudReadiness.supabase}
                    onClearTransactions={() => {}}
                    onFactoryReset={() => {}}
                    onShowToast={showPushToast}
                  />
                ) : (
                  <AttendanceHrPanel
                    activeUser={activeUser}
                    staffAccounts={operationalStaffAccounts}
                    currentBranch={currentBranch}
                    attendanceRecords={branchAttendanceRecords}
                    terminalMode={false}
                    controlledTab={payrollHubTab}
                    hideInnerTabs
                    onNavigateAccounting={() => handleTabChange('accounting')}
                    onShowToast={showPushToast}
                  />
                )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'inventory' && (
            <InventoryHppView
              rawMaterials={rawMaterials}
              menuItems={effectiveMenuItems}
              branches={accessibleBranches}
              currentBranch={currentBranch}
              onUpdateRawMaterial={async (mat, stockMovementType, stockReason, stockDelta) => {
                if (cloudReadiness.supabase) {
                  try {
                    const persistedStock = await saveCloudRawMaterial(mat, currentBranch.id, stockMovementType, stockReason, stockDelta);
                    // RPC mengembalikan saldo kanonik. Pakai langsung agar UI
                    // responsif tanpa query tambahan; broadcast cabang tetap
                    // menjadi rekonsiliasi untuk terminal lain.
                    if (Number.isFinite(stockDelta) && stockDelta !== 0) {
                      setRawMaterials((current) => current.map((item) => (
                        item.id === mat.id && item.branchId === currentBranch.id
                          ? { ...item, stockQuantity: persistedStock ?? mat.stockQuantity }
                          : item
                      )));
                    } else {
                      await refreshCloudCatalog(currentBranch.id, currentBranch.name);
                    }
                    showPushToast('Stok Diperbarui', `Bahan baku ${mat.name} tersimpan ke cloud.`);
                  } catch (error) {
                    showPushToast('Stok Gagal Disimpan', error instanceof Error ? error.message : 'Perubahan stok gagal.');
                    throw error;
                  }
                } else {
                  DBStorage.updateRawMaterial(mat);
                  setRawMaterials(DBStorage.getRawMaterials());
                  showPushToast('Stok Diperbarui', `Bahan baku ${mat.name} berhasil diperbarui.`);
                }
              }}
              onDeleteRawMaterial={(id) => {
                if (cloudReadiness.supabase) {
                  void deleteCloudRawMaterial(id, currentBranch.id)
                    .then(() => refreshCloudCatalog(currentBranch.id, currentBranch.name))
                    .then(() => showPushToast('Bahan Baku Dihapus', 'Bahan baku berhasil dihapus dari cloud.'))
                    .catch((error) => showPushToast('Hapus Gagal', error instanceof Error ? error.message : 'Bahan baku gagal dihapus.'));
                } else {
                  DBStorage.deleteRawMaterial(id);
                  setRawMaterials(DBStorage.getRawMaterials());
                  showPushToast('Bahan Baku Dihapus', 'Bahan baku berhasil dihapus dari sistem.');
                }
              }}
              onSaveMenuItem={(edited) => {
                const menu = keepMenuMasterStock(edited, menuItems);
                if (cloudReadiness.supabase) {
                  void saveCloudMenuItem(menu, currentBranch.id).then(() => refreshCloudCatalog(currentBranch.id, currentBranch.name)).then(() => showPushToast('Produk Menu Disimpan', `Produk menu ${menu.name} tersimpan ke cloud.`)).catch((error) => showPushToast('Menu Gagal Disimpan', error instanceof Error ? error.message : 'Produk gagal disimpan.'));
                } else {
                  DBStorage.saveMenuItem(menu);
                  setMenuItems(DBStorage.getMenuItems());
                  showPushToast('Produk Menu Disimpan', `Produk menu ${menu.name} berhasil disimpan.`);
                }
              }}
              onDeleteMenuItem={(id) => {
                if (cloudReadiness.supabase) {
                  void deleteCloudMenuItem(id, currentBranch.id)
                    .then(() => refreshCloudCatalog(currentBranch.id, currentBranch.name))
                    .then(() => showPushToast('Produk Dihapus', 'Produk menu berhasil dihapus dari cloud.'))
                    .catch((error) => showPushToast('Hapus Gagal', error instanceof Error ? error.message : 'Produk menu gagal dihapus.'));
                } else {
                  DBStorage.deleteMenuItem(id);
                  setMenuItems(DBStorage.getMenuItems());
                  showPushToast('Produk Dihapus', 'Produk menu berhasil dihapus dari sistem.');
                }
              }}
              onResetCatalogDefaults={() => {
                if (cloudReadiness.supabase) {
                  void refreshCloudCatalog().then(() => showPushToast('Katalog Disinkronkan', 'Master data dimuat ulang dari cloud.')).catch((error) => showPushToast('Sinkronisasi Gagal', error instanceof Error ? error.message : 'Katalog cloud gagal dimuat.'));
                } else {
                  const res = DBStorage.resetCatalogDefaults();
                  setMenuItems(res.menuItems);
                  setRawMaterials(res.rawMaterials);
                  showPushToast('Katalog Direset', 'Katalog menu & bahan baku berhasil dikembalikan ke standar resto.');
                }
              }}
              onRefreshCatalog={async () => {
                // Setelah opname hanya bahan baku yang berubah — tarik BAHAN saja
                // (ringan), bukan seluruh katalog menu+resep, demi hemat egress.
                if (!cloudReadiness.supabase) { setRawMaterials(DBStorage.getRawMaterials()); return; }
                const mats = await listCloudRawMaterials(currentBranch.id);
                setRawMaterials(mats.map((m) => ({ ...m, branchName: currentBranch.name })));
              }}
              canViewCost={['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)}
              canDeleteCatalog={['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN', 'KASIR'].includes(activeUser.role)}
              canResetCatalog={['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role)}
              onShowToast={showPushToast}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsExportView
              orders={systemPortal === 'OWNER' && ownerMonitorData.branchIds.length > 0 ? ownerMonitorData.orders : orders}
              menuItems={menuItems}
              rawMaterials={ownerMonitorData.rawMaterials.length > 0 ? ownerMonitorData.rawMaterials : rawMaterials}
              currentShift={currentShift}
              allShifts={shiftHistory}
              attendanceRecords={attendanceRecords}
              expenseRecords={expenseRecords}
              profile={profile}
              branches={accessibleBranches}
              currentBranchId={currentBranch.id}
              onPeriodRangeChange={refreshOwnerReportRange}
            />
          )}

          {activeTab === 'accounting' && (
            <AccountingJournalView
              currentBranch={currentBranch}
              activeUser={activeUser}
              onShowToast={showPushToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              profile={profile}
              onSaveProfile={saveScopedRestaurantProfile}
              staffAccounts={staffAccounts}
              branches={accessibleBranches}
              currentBranch={currentBranch}
              activeUserRole={activeUser.role}
              activeUserId={activeUser.id}
              onSaveStaff={saveStaff}
              onDeleteStaff={removeStaff}
              accessControl={accessControl}
              onSaveAccessControl={saveAccessRules}
              condimentGroups={condimentGroups}
              menuItems={menuItems}
              onSaveCondimentGroup={handleSaveCondimentGroup}
              onDeleteCondimentGroup={handleDeleteCondimentGroup}
              onToggleGroupActive={handleToggleGroupActive}
              onToggleOptionAvailable={handleToggleOptionAvailable}
              tables={branchTables}
              onToggleTableSelfOrder={handleToggleTableById}
              onToggleAllTables={handleToggleAllTables}
              onEnsureTables={handleEnsureCustomerOrderTables}
              cloudMode={cloudReadiness.supabase}
              onClearTransactions={() => {
                if (cloudReadiness.supabase) {
                  showPushToast('Pembersihan Cloud Dibatasi', 'Data transaksi cloud tidak dapat dihapus melalui pembersihan cache perangkat.');
                  return;
                }
                DBStorage.purgeDummyTrialData();
                setOrders(DBStorage.getOrders());
                setExpenseRecords(DBStorage.getExpenseRecords());
                setAttendanceRecords(DBStorage.getAttendanceRecords());
                setTables(DBStorage.getTables());
                setCurrentShift(DBStorage.getCurrentShift());
                setPendingSyncCount(0);
                showPushToast('Data Dummy Dibersihkan!', 'Seluruh riwayat transaksi, presensi, & shift telah dibersihkan. Siap untuk trial real-time!');
              }}
              onFactoryReset={() => {
                if (cloudReadiness.supabase) {
                  showPushToast('Reset Perangkat Dibatasi', 'Gunakan logout dan hapus konfigurasi printer secara terpisah; data cloud tidak terpengaruh cache browser.');
                  return;
                }
                localStorage.clear();
                window.location.reload();
              }}
              onShowToast={showPushToast}
            />
          )}
          </Suspense>
          </div>
        </main>
      </div>

      {/* Global Modals */}
      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => setIsPaymentModalOpen(false)}
        order={activeCheckoutOrder}
        profile={profile}
        onProcessPayment={handleProcessPayment}
        joinableOrders={joinableOrders}
        onProcessSettlement={cloudReadiness.supabase ? handleProcessSettlement : undefined}
      />

      {isSelfOrderModalOpen && (
        <Suspense fallback={null}>
          <CustomerSelfOrderModal
            isOpen
            onClose={() => setIsSelfOrderModalOpen(false)}
            tableNumber={selectedSelfOrderTable}
            tables={branchTables}
            menuItems={effectiveMenuItems}
            profile={profile}
            condimentGroups={condimentGroups}
            isSelfOrderSystemEnabled={isSelfOrderSystemEnabled}
            orders={branchOrders}
            onSubmitCustomerOrder={handleSubmitCustomerOrder}
            currentBranch={currentBranch}
            isShiftActive={currentShift?.status === 'OPEN'}
          />
        </Suspense>
      )}

      <CustomerTableManagementModal
        isOpen={isTableManagementOpen}
        onClose={() => setIsTableManagementOpen(false)}
        tables={branchTables}
        orders={branchOrders}
        targetTableNumbers={branchTargetTableNumbers}
        onEnsureTables={canManageTableInventory ? handleEnsureCustomerOrderTables : undefined}
        onToggleTableSelfOrder={handleToggleTableById}
        onToggleAllTables={handleToggleAllTables}
        condimentGroups={condimentGroups}
        onToggleOptionAvailable={handleToggleOptionAvailable}
        onRestoreAllOptions={handleRestoreAllOptions}
        menuItems={menuItems}
        outOfStockMenuIds={outOfStockMenuIds}
        onToggleMenuAvailable={handleToggleMenuAvailable}
        initialTab={tableManagementTab}
      />

      <QuickTableModal
        isOpen={isQuickTableModalOpen}
        onClose={() => setIsQuickTableModalOpen(false)}
        tables={branchTables}
        orders={branchOrders}
        branchId={currentBranch.id}
        onTableUpdated={handleTableSessionUpdated}
        onToggleSelfOrder={handleToggleTableSelfOrder}
        onClearTableStatus={handleClearTableStatus}
        onSetTableOccupied={handleSetTableOccupied}
        onSelectTableForOrder={(tableNumber) => {
          setTableSelectionRequest({ tableNumber, requestId: Date.now() });
          setActiveTab('pos');
        }}
        onToggleAllSelfOrder={handleToggleAllTables}
        onResetAllTablesToFree={handleResetAllTablesToFree}
        onAddNewTable={handleAddNewTable}
        onOpenQrPrint={() => setIsQrPrintOpen(true)}
        onShowToast={showPushToast}
      />

      <QrLabelPrintModal
        isOpen={isQrPrintOpen}
        onClose={() => setIsQrPrintOpen(false)}
        tables={branchTables}
        currentBranch={currentBranch}
        profile={profile}
        selfOrderBaseUrl={branchOperationalConfig.selfOrderBaseUrl}
        tenantId={branchOperationalConfig.tenantId}
        publicOrderSlug={branchOperationalConfig.publicOrderSlug}
      />

      <ThermalReceiptModal
        isOpen={isPrinterModalOpen}
        onClose={() => setIsPrinterModalOpen(false)}
        config={printerConfig}
        onSaveConfig={(cfg) => {
          saveDevicePrinterConfig(cfg);
          setPrinterConfig(cfg);
        }}
      />
    </div>
  );
}
