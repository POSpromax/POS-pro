import { isTakeAwayNote, summarizeTakeAway } from '../utils/takeAway';
import { Order, RestaurantProfile, PrinterConfig, Shift, CondimentGroup, MenuItem } from '../types/pos';
import { formatOrderPayment, formatPaymentMethodLabel, ONLINE_MERCHANT_META, resolveOrderMerchantChannel } from '../utils/merchantChannel';
import {
  connectAndroidPrinter,
  disconnectAndroidPrinter,
  getAndroidPrinterBridge,
  isAndroidPrinterAvailable,
  isAndroidPrinterConnected,
  printAndroidBase64,
  reconnectAndroidPrinter,
} from './androidPrinterBridge';
import { summarizeCondimentOptions } from '../utils/condimentUtils';

type PrinterTransport = 'WEB_BLE' | 'ANDROID_NATIVE';

export interface PrinterRuntimeStatus {
  connected: boolean;
  connecting: boolean;
  transport: PrinterTransport | null;
  deviceName?: string;
  error?: string;
}

export interface PrinterConnectionResult {
  success: boolean;
  deviceName?: string;
  transport?: PrinterTransport;
  configPatch?: Partial<PrinterConfig>;
  error?: string;
}

export interface ZReportData {
  shift: Shift;
  posOmset?: number;
  qrisSales: number;
  debitSales: number;
  merchantSales?: number;
  merchantBreakdown?: {
    GRABFOOD: number;
    SHOPEEFOOD: number;
    GOFOOD: number;
  };
  totalDiscount: number;
  totalTax: number;
  expectedCash: number;
  actualCash: number;
  varianceAmount: number;
  voidCount: number;
  voidAmount: number;
}

const BLE_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
];

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const blockSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + blockSize));
  }
  return btoa(binary);
};

const wait = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

/** Bagian dapur yang dicetak; item di luar daftar ini tidak ikut ke tiket. */
export interface KitchenTicketStation {
  label: string;
  itemIds: Set<string>;
}

export class BluetoothPrinterService {
  private static device: any = null;
  private static gattServer: any = null;
  private static printCharacteristic: any = null;
  private static activeTransport: PrinterTransport | null = null;
  private static printQueue: Promise<unknown> = Promise.resolve();
  private static listeners = new Set<(status: PrinterRuntimeStatus) => void>();
  private static runtimeStatus: PrinterRuntimeStatus = {
    connected: false,
    connecting: false,
    transport: null,
  };
  // Auto-reconnect state: simpan config terakhir agar bisa menyambung ulang
  // sendiri saat printer putus mendadak (bukan karena user menekan disconnect).
  private static lastConfig: PrinterConfig | null = null;
  private static intentionalDisconnect = false;
  private static autoReconnectTimer: number | null = null;
  private static autoReconnectAttempts = 0;

  private static updateStatus(patch: Partial<PrinterRuntimeStatus>) {
    this.runtimeStatus = { ...this.runtimeStatus, ...patch };
    this.listeners.forEach((listener) => listener(this.runtimeStatus));
  }

  // Dipanggil setiap koneksi berhasil: catat config & reset state auto-reconnect.
  private static onConnected(config?: PrinterConfig) {
    if (config) this.lastConfig = config;
    this.intentionalDisconnect = false;
    this.autoReconnectAttempts = 0;
    if (this.autoReconnectTimer !== null) {
      window.clearTimeout(this.autoReconnectTimer);
      this.autoReconnectTimer = null;
    }
  }

  // Coba sambung ulang otomatis dengan backoff (1s,2s,4s,8s; maks 5x), hanya
  // untuk putus tak sengaja pada perangkat yang sudah pernah diizinkan.
  private static scheduleAutoReconnect() {
    if (this.intentionalDisconnect || !this.lastConfig) return;
    if (this.autoReconnectTimer !== null || this.autoReconnectAttempts >= 5) return;
    const delay = Math.min(8000, 1000 * 2 ** this.autoReconnectAttempts);
    this.autoReconnectAttempts += 1;
    this.autoReconnectTimer = window.setTimeout(async () => {
      this.autoReconnectTimer = null;
      if (this.intentionalDisconnect || this.runtimeStatus.connected || !this.lastConfig) return;
      const ok = await this.reconnect(this.lastConfig).catch(() => false);
      if (!ok) this.scheduleAutoReconnect();
    }, delay);
  }

  // Web BLE tidak bisa menjaga koneksi saat PWA di-background (OS men-suspend
  // halaman & memutus GATT). Saat POS kembali ke depan (buka lagi dari
  // ShopeeFood/Grab), reset backoff dan langsung coba sambung ulang supaya
  // printer siap tanpa operator membuka Setup Printer.
  static resumeReconnect() {
    if (this.intentionalDisconnect || this.runtimeStatus.connected || !this.lastConfig) return;
    if (this.autoReconnectTimer !== null) {
      window.clearTimeout(this.autoReconnectTimer);
      this.autoReconnectTimer = null;
    }
    this.autoReconnectAttempts = 0;
    this.scheduleAutoReconnect();
  }

  static subscribe(listener: (status: PrinterRuntimeStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.runtimeStatus);
    return () => this.listeners.delete(listener);
  }

  static async getStatus(): Promise<PrinterRuntimeStatus> {
    if (this.activeTransport === 'ANDROID_NATIVE') {
      const connected = await isAndroidPrinterConnected();
      this.updateStatus({ connected });
    } else if (this.activeTransport === 'WEB_BLE') {
      this.updateStatus({ connected: Boolean(this.printCharacteristic && this.gattServer?.connected) });
    }
    return this.runtimeStatus;
  }

  static async getCapabilities(): Promise<{ webBle: boolean; androidNative: boolean; secureContext: boolean }> {
    return {
      webBle: typeof navigator !== 'undefined' && 'bluetooth' in navigator,
      androidNative: await isAndroidPrinterAvailable(),
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
    };
  }

  static get isConnected(): boolean {
    return this.runtimeStatus.connected;
  }

  static async connectBluetoothDevice(config?: PrinterConfig): Promise<PrinterConnectionResult> {
    if (this.runtimeStatus.connecting) {
      return { success: false, error: 'Proses koneksi printer masih berjalan.' };
    }
    this.updateStatus({ connecting: true, error: undefined });
    try {
      const requestedTransport = config?.transport || 'AUTO';
      // Pada PWA jangan melakukan await sebelum requestDevice(): Chrome
      // mensyaratkan chooser Bluetooth tetap berada dalam user activation.
      const nativeAvailable = getAndroidPrinterBridge() ? await isAndroidPrinterAvailable() : false;
      if (requestedTransport === 'ANDROID_NATIVE' && !nativeAvailable) {
        throw new Error('Driver Android Classic/SPP hanya tersedia di APK POS-PRO. Gunakan mode Otomatis/PWA BLE atau buka aplikasi Android.');
      }
      if (nativeAvailable && requestedTransport !== 'WEB_BLE') {
        const nativeDevice = await connectAndroidPrinter();
        this.activeTransport = 'ANDROID_NATIVE';
        this.onConnected(config);
        this.updateStatus({
          connected: true,
          connecting: false,
          transport: 'ANDROID_NATIVE',
          deviceName: nativeDevice.name,
        });
        return {
          success: true,
          deviceName: nativeDevice.name,
          transport: 'ANDROID_NATIVE',
          configPatch: {
            transport: 'ANDROID_NATIVE',
            bluetoothAddress: nativeDevice.address,
            lastConnectedAt: new Date().toISOString(),
          },
        };
      }

      const webResult = await this.connectWebBle(config);
      if (webResult.success) this.onConnected(config);
      return webResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Koneksi Bluetooth dibatalkan.';
      this.updateStatus({ connected: false, connecting: false, error: message });
      return { success: false, error: message };
    }
  }

  private static async connectWebBle(config?: PrinterConfig): Promise<PrinterConnectionResult> {
    if (typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
      throw new Error('Web Bluetooth tidak didukung. Printer Classic/SPP memerlukan aplikasi Android.');
    }
    if (!window.isSecureContext) {
      throw new Error('Bluetooth PWA hanya tersedia melalui HTTPS atau localhost.');
    }

    const bluetooth = (navigator as any).bluetooth;
    const device = await bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_SERVICE_UUIDS,
    });
    const discovered = await this.attachWebBleDevice(device);
    return {
      success: true,
      deviceName: device.name || 'Printer Thermal BLE',
      transport: 'WEB_BLE',
      configPatch: {
        transport: 'WEB_BLE',
        deviceId: device.id,
        deviceName: device.name || 'Printer Thermal BLE',
        serviceUuid: discovered.serviceUuid,
        characteristicUuid: discovered.characteristicUuid,
        chunkSize: config?.chunkSize || 128,
        lastConnectedAt: new Date().toISOString(),
      },
    };
  }

  private static async attachWebBleDevice(device: any): Promise<{ serviceUuid: string; characteristicUuid: string }> {
    const server = await device.gatt?.connect();
    if (!server) throw new Error('Printer tidak menyediakan koneksi BLE/GATT. Kemungkinan perangkat memakai Bluetooth Classic/SPP.');

    let writableCharacteristic: any = null;
    let matchedServiceUuid = '';
    const services = await server.getPrimaryServices();
    for (const service of services) {
      const characteristics = await service.getCharacteristics();
      writableCharacteristic = characteristics.find((characteristic: any) => (
        characteristic.properties.write || characteristic.properties.writeWithoutResponse
      ));
      if (writableCharacteristic) {
        matchedServiceUuid = String(service.uuid);
        break;
      }
    }
    if (!writableCharacteristic) {
      server.disconnect();
      throw new Error('Karakteristik tulis ESC/POS tidak ditemukan. Gunakan driver Android atau daftarkan UUID printer ini.');
    }

    if (this.device && this.device !== device) {
      this.device.removeEventListener?.('gattserverdisconnected', this.handleWebBleDisconnected);
    }
    this.device = device;
    this.gattServer = server;
    this.printCharacteristic = writableCharacteristic;
    this.activeTransport = 'WEB_BLE';
    device.addEventListener?.('gattserverdisconnected', this.handleWebBleDisconnected);
    this.updateStatus({
      connected: true,
      connecting: false,
      transport: 'WEB_BLE',
      deviceName: device.name || 'Printer Thermal BLE',
      error: undefined,
    });
    return { serviceUuid: matchedServiceUuid, characteristicUuid: String(writableCharacteristic.uuid) };
  }

  private static handleWebBleDisconnected = () => {
    BluetoothPrinterService.gattServer = null;
    BluetoothPrinterService.printCharacteristic = null;
    BluetoothPrinterService.updateStatus({ connected: false, connecting: false, error: 'Printer terputus.' });
    // Putus mendadak (idle) → coba sambung ulang sendiri, tanpa perlu operator
    // membuka Setup Printer.
    BluetoothPrinterService.scheduleAutoReconnect();
  };

  static async reconnect(config: PrinterConfig): Promise<boolean> {
    // Simpan config sedari awal supaya auto-reconnect (foreground/disconnect)
    // tetap punya rujukan meski attempt ini gagal — penting setelah reload yang
    // menghapus state runtime.
    this.lastConfig = config;
    this.intentionalDisconnect = false;
    const preferred = config.transport || 'AUTO';
    if (preferred !== 'WEB_BLE' && await isAndroidPrinterAvailable()) {
      const connected = await reconnectAndroidPrinter(config.bluetoothAddress);
      if (connected) {
        this.activeTransport = 'ANDROID_NATIVE';
        this.onConnected(config);
        this.updateStatus({ connected: true, transport: 'ANDROID_NATIVE', deviceName: config.deviceName, error: undefined });
        return true;
      }
    }

    if (preferred === 'ANDROID_NATIVE' || !config.deviceId || typeof navigator === 'undefined' || !('bluetooth' in navigator)) {
      return false;
    }
    try {
      const bluetooth = (navigator as any).bluetooth;
      if (typeof bluetooth.getDevices !== 'function') return false;
      const permittedDevices = await bluetooth.getDevices();
      const remembered = permittedDevices.find((device: any) => device.id === config.deviceId);
      if (!remembered) return false;
      await this.attachWebBleDevice(remembered);
      this.onConnected(config);
      return true;
    } catch (error) {
      this.updateStatus({ connected: false, error: error instanceof Error ? error.message : 'Reconnect printer gagal.' });
      return false;
    }
  }

  static async disconnect(): Promise<void> {
    // Tandai sebagai disengaja agar auto-reconnect tidak melawan keputusan user.
    this.intentionalDisconnect = true;
    if (this.autoReconnectTimer !== null) {
      window.clearTimeout(this.autoReconnectTimer);
      this.autoReconnectTimer = null;
    }
    try {
      if (this.activeTransport === 'ANDROID_NATIVE') await disconnectAndroidPrinter();
      if (this.device) this.device.removeEventListener?.('gattserverdisconnected', this.handleWebBleDisconnected);
      if (this.gattServer?.connected) this.gattServer.disconnect();
    } finally {
      this.device = null;
      this.gattServer = null;
      this.printCharacteristic = null;
      this.activeTransport = null;
      this.updateStatus({ connected: false, connecting: false, transport: null, error: undefined });
    }
  }

  static async printReceipt(order: Order, profile: RestaurantProfile, config: PrinterConfig): Promise<{ success: boolean; error?: string }> {
    return this.enqueuePrint(() => this.performPrint(this.generateReceiptBytes(order, profile, config), config));
  }

  static async printKitchenTicket(order: Order, profile: RestaurantProfile, config: PrinterConfig, condimentGroups: CondimentGroup[] = [], menuItems: MenuItem[] = [], addedItemIds?: Set<string>, station?: KitchenTicketStation): Promise<{ success: boolean; error?: string }> {
    return this.enqueuePrint(() => this.performPrint(this.generateKitchenTicketBytes(order, profile, config, condimentGroups, menuItems, addedItemIds, station), config));
  }

  static async printZReport(report: ZReportData, profile: RestaurantProfile, config: PrinterConfig): Promise<{ success: boolean; error?: string }> {
    return this.enqueuePrint(() => this.performPrint(this.generateZReportBytes(report, profile, config), config));
  }

  static async testPrint(config: PrinterConfig): Promise<{ success: boolean; error?: string }> {
    const width = config.paperSize === '80mm' ? 48 : 32;
    const now = new Date().toLocaleString('id-ID');
    const text = `\x1B\x40\x1B\x61\x01TEST PRINTER POS-PRO\n${config.deviceName}\n${now}\n${'-'.repeat(width)}\nKoneksi dan ESC/POS siap.\n\n\n`;
    return this.enqueuePrint(() => this.performPrint(new TextEncoder().encode(text), config));
  }

  private static async enqueuePrint(task: () => Promise<{ success: boolean; error?: string }>) {
    const queued = this.printQueue.then(task, task);
    this.printQueue = queued.then(() => undefined, () => undefined);
    return queued;
  }

  private static async performPrint(bytes: Uint8Array, config: PrinterConfig, isRetry = false): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.runtimeStatus.connected && !(await this.reconnect(config))) {
        return { success: false, error: 'Printer belum terhubung. Buka Setup Printer lalu pilih perangkat.' };
      }
      if (this.activeTransport === 'ANDROID_NATIVE') {
        await printAndroidBase64(bytesToBase64(bytes));
      } else {
        await this.writeWebBle(bytes, config.chunkSize || 128);
      }
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Gagal mencetak struk.';
      this.updateStatus({ connected: false, error: message });
      // Printer BLE/SPP murah kerap memutus koneksi diam-diam saat idle.
      // Coba sambungkan ulang sekali secara otomatis sebelum melaporkan gagal,
      // supaya operator tidak perlu membuka Setup Printer manual tiap kali ini terjadi.
      if (!isRetry && await this.reconnect(config)) {
        return this.performPrint(bytes, config, true);
      }
      return { success: false, error: message };
    }
  }

  private static async writeWebBle(bytes: Uint8Array, preferredChunkSize: number): Promise<void> {
    if (!this.printCharacteristic || !this.gattServer?.connected) throw new Error('Koneksi BLE printer terputus.');
    const sizes = [...new Set([preferredChunkSize, 128, 64, 20])].filter((size) => size > 0).sort((a, b) => b - a);
    let sizeIndex = Math.max(0, sizes.findIndex((size) => size <= preferredChunkSize));
    let offset = 0;
    while (offset < bytes.length) {
      const chunkSize = sizes[sizeIndex] || 20;
      const chunk = bytes.slice(offset, offset + chunkSize);
      try {
        if (this.printCharacteristic.properties.writeWithoutResponse) {
          await this.printCharacteristic.writeValueWithoutResponse(chunk);
        } else {
          await this.printCharacteristic.writeValue(chunk);
        }
        offset += chunk.length;
        await wait(12);
      } catch (error) {
        if (sizeIndex < sizes.length - 1) {
          sizeIndex += 1;
          continue;
        }
        throw error;
      }
    }
  }

  // Format Receipt Text to ESC/POS bytes array
  static generateReceiptBytes(order: Order, profile: RestaurantProfile, config: PrinterConfig): Uint8Array {
    const encoder = new TextEncoder();
    const lineWidth = config.paperSize === '80mm' ? 48 : 32;

    const centerText = (str: string) => `${str.slice(0, lineWidth)}\n`;

    const justifyText = (left: string, right: string) => {
      const spaceNeeded = lineWidth - left.length - right.length;
      if (spaceNeeded <= 0) return left.slice(0, Math.max(0, lineWidth - right.length - 1)) + ' ' + right + '\n';
      return left + ' '.repeat(spaceNeeded) + right + '\n';
    };

    const separator = '-'.repeat(lineWidth) + '\n';
    let text = '\x1B\x40';
    text += '\x1B\x61\x01';
    // Paling atas: petugas langsung tahu pesanan ini dibawa pulang.
    const takeAway = summarizeTakeAway(order);
    if (takeAway.quantity > 0) {
      text += `\x1D\x21\x11\x1B\x45\x01${takeAway.all ? 'TAKE AWAY' : 'ADA TAKE AWAY'}\n\x1B\x45\x00\x1D\x21\x00`;
      if (!takeAway.all) text += centerText(`${takeAway.quantity} porsi dibungkus`);
    }
    // Tagihan sebelum bayar jangan sampai dikira bukti lunas.
    const isUnpaid = order.paymentStatus !== 'PAID';
    text += centerText(profile.name.toUpperCase());
    if (isUnpaid) text += `\x1B\x45\x01${centerText('TAGIHAN - BELUM LUNAS')}\x1B\x45\x00`;
    text += centerText(`NOTA ${order.orderNumber}`);
    if (profile.phone) text += centerText(`Telp: ${profile.phone}`);
    text += separator;

    text += '\x1B\x61\x00';
    const createdAt = new Date(order.createdAt);
    const dateStr = createdAt.toLocaleDateString('id-ID');
    const timeStr = createdAt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const ordMerchant = resolveOrderMerchantChannel(order);
    const typeText = ordMerchant
      ? `ONLINE - ${ONLINE_MERCHANT_META[ordMerchant].fullLabel.toUpperCase()}${order.merchantOrderCode ? ` #${order.merchantOrderCode}` : ''}`
      : (order.type === 'DINE_IN' ? `DINE IN / MEJA ${order.tableNumber}` : 'TAKE AWAY');
    text += justifyText('TGL / JAM', `${dateStr} ${timeStr}`);
    text += justifyText('TIPE', typeText);
    text += justifyText('KASIR', order.cashierName || '-');
    text += justifyText('PELANGGAN', order.customerName || 'Guest');
    text += separator;

    order.items.forEach((item) => {
      text += `${item.menuName}\n`;
      text += justifyText(`  ${item.quantity} x ${item.price.toLocaleString('id-ID')}`, (item.quantity * item.price).toLocaleString('id-ID'));
    });

    text += separator;
    text += justifyText('SUBTOTAL', `Rp ${order.subtotal.toLocaleString('id-ID')}`);
    if (order.tax > 0) text += justifyText('PAJAK', `Rp ${order.tax.toLocaleString('id-ID')}`);
    if (order.discount > 0) text += justifyText('DISKON', `-Rp ${order.discount.toLocaleString('id-ID')}`);
    text += separator;
    text += justifyText(ordMerchant ? 'KOTOR MERCHANT' : 'TOTAL', `Rp ${order.total.toLocaleString('id-ID')}`);
    if (!isUnpaid) text += justifyText('METODE', formatOrderPayment(order));
    if (!isUnpaid && order.payments?.length) {
      order.payments.forEach((part) => {
        text += justifyText(`  ${formatPaymentMethodLabel(part.method)}`, `Rp ${part.amount.toLocaleString('id-ID')}`);
      });
      if (order.change) {
        const cash = order.payments.find((part) => part.method === 'CASH')?.amount || 0;
        text += justifyText('UANG TUNAI', `Rp ${(cash + order.change).toLocaleString('id-ID')}`);
        text += justifyText('KEMBALI', `Rp ${order.change.toLocaleString('id-ID')}`);
      }
    } else if (!isUnpaid && !ordMerchant && order.paymentMethod === 'CASH' && order.cashPaid) {
      text += justifyText('BAYAR (CASH)', `Rp ${order.cashPaid.toLocaleString('id-ID')}`);
      text += justifyText('KEMBALI', `Rp ${(order.change || 0).toLocaleString('id-ID')}`);
    }
    text += separator;
    text += '\x1B\x61\x01';
    if (profile.address) text += centerText(profile.address);
    text += centerText(profile.receiptFooter || 'TERIMA KASIH ATAS KUNJUNGAN ANDA');
    text += '\n\n\n';
    if (config.paperSize === '80mm') text += '\x1D\x56\x41\x03';
    return encoder.encode(text);
  }

  static generateZReportBytes(report: ZReportData, profile: RestaurantProfile, config: PrinterConfig): Uint8Array {
    const encoder = new TextEncoder();
    const lineWidth = config.paperSize === '80mm' ? 48 : 32;
    const separator = '-'.repeat(lineWidth) + '\n';
    const center = (value: string) => `${value.slice(0, lineWidth)}\n`;
    const justify = (left: string, right: string) => {
      const gap = lineWidth - left.length - right.length;
      return gap > 0 ? `${left}${' '.repeat(gap)}${right}\n` : `${left.slice(0, Math.max(0, lineWidth - right.length - 1))} ${right}\n`;
    };
    const money = (value: number) => `Rp ${value.toLocaleString('id-ID')}`;
    const { shift } = report;
    const endTime = shift.endTime ? new Date(shift.endTime) : new Date();
    let text = '\x1B\x40\x1B\x61\x01';
    text += center(profile.name.toUpperCase());
    if (profile.phone) text += center(`Telp: ${profile.phone}`);
    text += '\x1D\x21\x11' + center('Z-REPORT') + '\x1D\x21\x00';
    text += separator + '\x1B\x61\x00';
    text += justify('SHIFT', shift.id.slice(-8).toUpperCase());
    text += justify('BUKA', new Date(shift.startTime).toLocaleString('id-ID'));
    text += justify('TUTUP', endTime.toLocaleString('id-ID'));
    text += justify('KASIR', shift.staffName || '-');
    text += separator;
    const posOmset = report.posOmset ?? (shift.posOmset ?? (shift.cashSales + report.qrisSales + report.debitSales));
    const merchantSales = report.merchantSales ?? (shift.merchantOmset || 0);
    const mb = report.merchantBreakdown || shift.merchantBreakdown || { GRABFOOD: 0, SHOPEEFOOD: 0, GOFOOD: 0 };
    text += justify('MODAL AWAL', money(shift.initialCash));
    text += separator;
    text += center('PENJUALAN ORDER POS');
    text += justify('CASH (TUNAI)', money(shift.cashSales));
    text += justify('QRIS', money(report.qrisSales));
    text += justify('DEBIT / EDC', money(report.debitSales));
    text += justify('DISKON POS', `-${money(report.totalDiscount)}`);
    text += justify('PAJAK POS', money(report.totalTax));
    text += justify('TOTAL ORDER POS', money(posOmset));
    text += separator;
    text += center('MERCHANT ONLINE (KOTOR)');
    text += justify('GRABFOOD', money(mb.GRABFOOD));
    text += justify('SHOPEEFOOD', money(mb.SHOPEEFOOD));
    text += justify('GOFOOD', money(mb.GOFOOD));
    text += justify('TOTAL MERCHANT', money(merchantSales));
    text += separator;
    text += justify('OMZET GABUNGAN', money(shift.grossOmset));
    text += separator;
    text += justify('PEMASUKAN', money(shift.totalIncome));
    text += justify('PENGELUARAN', `-${money(shift.totalExpense)}`);
    text += justify('EXPECTED CASH', money(report.expectedCash));
    text += justify('ACTUAL CASH', money(report.actualCash));
    const variance = Number(report.varianceAmount || 0);
    text += justify(variance < 0 ? 'SELISIH (KURANG)' : variance > 0 ? 'SELISIH (LEBIH)' : 'SELISIH', `${variance < 0 ? '-' : variance > 0 ? '+' : ''}${money(Math.abs(variance))}`);
    if (report.expectedCash < 0) text += justify('CATATAN', 'PENGELUARAN > KAS');
    if (report.voidCount > 0) {
      text += separator;
      text += justify('ORDER VOID', `${report.voidCount}x`);
      text += justify('NILAI VOID', money(report.voidAmount));
    }
    text += separator + '\x1B\x61\x01';
    if (profile.address) text += center(profile.address);
    text += center('SHIFT CLOSED') + '\n\n\n';
    if (config.paperSize === '80mm') text += '\x1D\x56\x41\x03';
    return encoder.encode(text);
  }

  /**
   * Tiket produksi sengaja tidak membawa harga, total, ataupun metode bayar.
   * Kertas dapur hanya memuat informasi yang diperlukan untuk memasak dan
   * mengantar, dengan kuantitas/item dibuat lebih besar agar cepat dipindai.
   */
  static generateKitchenTicketBytes(order: Order, profile: RestaurantProfile, config: PrinterConfig, condimentGroups: CondimentGroup[] = [], menuItems: MenuItem[] = [], addedItemIds?: Set<string>, station?: KitchenTicketStation): Uint8Array {
    const encoder = new TextEncoder();
    const lineWidth = config.paperSize === '80mm' ? 48 : 32;
    const separator = '-'.repeat(lineWidth) + '\n';
    const wrap = (value: string, prefix = '', totalWidth = lineWidth) => {
      const width = Math.max(8, totalWidth - prefix.length);
      const words = value.trim().split(/\s+/);
      const lines: string[] = [];
      let current = '';
      for (const word of words) {
        if (`${current} ${word}`.trim().length > width && current) {
          lines.push(prefix + current);
          current = word;
        } else {
          current = `${current} ${word}`.trim();
        }
      }
      if (current) lines.push(prefix + current);
      return lines.join('\n') + (lines.length ? '\n' : '');
    };

    const createdAt = new Date(order.createdAt);
    const dateTime = createdAt.toLocaleString('id-ID', {
      day: '2-digit', month: '2-digit', year: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
    const orderLabel = order.dailyNumber ? `#${String(order.dailyNumber).padStart(3, '0')}` : order.orderNumber;
    const kitchenMerchant = resolveOrderMerchantChannel(order);
    const orderContext = [
      orderLabel,
      kitchenMerchant
        ? `${ONLINE_MERCHANT_META[kitchenMerchant].shortLabel.toUpperCase()}${order.merchantOrderCode ? ` #${order.merchantOrderCode}` : ''}`
        : (order.type === 'DINE_IN' ? `MEJA ${order.tableNumber || '-'}` : 'TAKE AWAY'),
      dateTime,
    ].join('   ');
    void orderContext;
    // ESC/POS: tebal, inverse (putih di atas hitam), dan ukuran ganda.
    //
    // Keterbacaan (audit "huruf berdiri, pusing dibaca"): dulu nama menu
    // dicetak TINGGI GANDA dengan lebar NORMAL (GS ! 0x01) + KAPITAL + tebal,
    // sehingga huruf jadi tinggi-kurus dan barisnya rapat. Sekarang:
    // - nama menu memakai ukuran 2x PROPORSIONAL (GS ! 0x11: tinggi & lebar
    //   ganda) dengan huruf sesuai penulisan menu (bukan kapital semua);
    // - font A (12x24, paling tajam) dikunci, karena sebagian printer
    //   bawaannya font B yang tipis;
    // - jarak baris dilonggarkan (ESC 3) supaya baris tidak menempel;
    // - tebal hanya untuk yang penting (tujuan, nama menu, varian, catatan).
    const FONT_A = '\x1B\x4D\x00';
    const LINE_AIRY = '\x1B\x33\x2A';
    const LINE_DEFAULT = '\x1B\x33\x1E';
    const BOLD_ON = '\x1B\x45\x01';
    const BOLD_OFF = '\x1B\x45\x00';
    const INV_ON = '\x1D\x42\x01';
    const INV_OFF = '\x1D\x42\x00';
    const SIZE_2X = '\x1D\x21\x11';
    const SIZE_NORMAL = '\x1D\x21\x00';
    const halfWidth = Math.floor(lineWidth / 2);
    const heavySeparator = '='.repeat(lineWidth) + '\n';
    const destination = kitchenMerchant
      ? `${ONLINE_MERCHANT_META[kitchenMerchant].shortLabel.toUpperCase()}${order.merchantOrderCode ? ` #${order.merchantOrderCode}` : ''}`
      : (order.type === 'DINE_IN' ? `MEJA ${order.tableNumber || '-'}` : 'TAKE AWAY');
    const sourceLabel = order.source === 'SELF_ORDER' ? 'SELF ORDER' : kitchenMerchant ? 'ONLINE' : 'KASIR';

    let text = '\x1B\x40' + FONT_A + LINE_AIRY + '\x1B\x61\x01';
    const added = addedItemIds?.size ? order.items.filter((item) => addedItemIds.has(item.id)) : [];
    const pendingItems = order.items.filter((item) => item.status !== 'DONE');
    const dueItems = added.length ? added : pendingItems.length > 0 ? pendingItems : order.items;
    // Dicek sebelum disaring stasiun: tiket minuman saja bukan berarti tambahan.
    const isAddonTicket = dueItems.length < order.items.length;
    const atStation = (items: Order['items']) => station ? items.filter((item) => station.itemIds.has(item.id)) : items;
    const stationItems = atStation(dueItems);
    const itemsForTicket = stationItems.length ? stationItems : atStation(order.items);
    // Take away paling atas dan disorot: dulu hanya terselip di catatan item.
    const takeAway = summarizeTakeAway(added.length || station ? { ...order, items: itemsForTicket } : order);
    if (takeAway.quantity > 0) {
      text += INV_ON + SIZE_2X + BOLD_ON + (takeAway.all ? ' TAKE AWAY ' : ' ADA TAKE AWAY ') + BOLD_OFF + SIZE_NORMAL + INV_OFF + '\n';
      if (!takeAway.all) text += BOLD_ON + wrap(`${takeAway.quantity} porsi dibungkus`) + BOLD_OFF;
    }
    // Tujuan (MEJA / platform) paling besar: yang pertama dicari koki.
    if (destination !== 'TAKE AWAY' || takeAway.quantity === 0) {
      text += SIZE_2X + BOLD_ON + wrap(destination, '', halfWidth) + BOLD_OFF + SIZE_NORMAL;
    }
    text += INV_ON + BOLD_ON + ` ${sourceLabel} ` + BOLD_OFF + INV_OFF + '\n';
    // Tiket sebagian harus terbaca jelas, supaya tidak dikira seluruh pesanan.
    if (station) text += BOLD_ON + wrap(`KHUSUS ${station.label}`) + BOLD_OFF;
    text += '\x1B\x61\x00';
    text += wrap(`${orderLabel}  ${dateTime}`);
    if (order.customerName) text += wrap(`Pelanggan: ${order.customerName}`);
    text += heavySeparator;

    // Urutkan item mengikuti kategori seperti tampilan Kitchen Monitor
    // (BAKSO → MIE AYAM → MAKANAN → TAMBAHAN → KRIUK → BUNDLING → MINUMAN;
    // kategori tak dikenal tepat sebelum MINUMAN). Item asli tidak diubah.
    const DEFAULT_CATEGORY_ORDER = ['BAKSO', 'MIE AYAM', 'MAKANAN', 'TAMBAHAN', 'KRIUK', 'BUNDLING', 'MINUMAN'];
    const CATEGORY_ORDER = [
      ...(profile.kdsCategoryOrder || []).map((category) => String(category).trim().toUpperCase()),
      ...DEFAULT_CATEGORY_ORDER,
    ].filter((category, index, list) => category && list.indexOf(category) === index);
    const menuCategoryById = new Map(menuItems.map((item) => [item.id, String(item.category || '').trim().toUpperCase()]));
    const menuRankById = new Map(menuItems.map((item, index) => [item.id, index]));
    const categoryRank = (category?: string): number => {
      const normalized = String(category || '').trim().toUpperCase();
      const index = CATEGORY_ORDER.indexOf(normalized);
      if (index >= 0) return index;
      const drinkIndex = CATEGORY_ORDER.indexOf('MINUMAN');
      return drinkIndex >= 0 ? drinkIndex - 0.5 : CATEGORY_ORDER.length;
    };
    if (isAddonTicket) {
      text += '\x1B\x61\x01' + INV_ON + SIZE_2X + BOLD_ON + ' TAMBAHAN \n' + BOLD_OFF + SIZE_NORMAL + INV_OFF + '\x1B\x61\x00';
      text += separator;
    }
    const sortedItems = itemsForTicket
      .map((item, index) => ({
        item,
        index,
        category: menuCategoryById.get(item.menuId) || item.category,
        menuRank: menuRankById.get(item.menuId) ?? Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => (categoryRank(a.category) - categoryRank(b.category)) || (a.menuRank - b.menuRank) || (a.index - b.index))
      .map((entry) => entry.item);

    // Gabungkan item dengan menu sama: qty total tampil besar, lalu setiap
    // varian isian/topping/catatan yang BERBEDA dipisah dengan pembeda [A], [B], …
    // supaya koki tidak salah racik dan catatan tidak tenggelam.
    const condimentText = (item: typeof sortedItems[number]) => (item.selectedCondiments || [])
      .map((group) => `${group.groupName}: ${condimentGroups.length ? summarizeCondimentOptions(group, condimentGroups) : group.options.join(', ')}`);
    type Variant = { qty: number; condiments: string[]; notes: string };
    const groups: Array<{ name: string; qty: number; variants: Variant[] }> = [];
    const groupIndex = new Map<string, number>();
    sortedItems.forEach((item) => {
      const key = item.menuId || item.menuName;
      let gi = groupIndex.get(key);
      if (gi === undefined) {
        gi = groups.push({ name: item.menuName, qty: 0, variants: [] }) - 1;
        groupIndex.set(key, gi);
      }
      const group = groups[gi];
      const condiments = condimentText(item);
      const notes = String(item.notes || '').trim();
      const sig = `${condiments.join('|')}#${notes}`;
      const existing = group.variants.find((v) => `${v.condiments.join('|')}#${v.notes}` === sig);
      if (existing) existing.qty += item.quantity; else group.variants.push({ qty: item.quantity, condiments, notes });
      group.qty += item.quantity;
    });

    let totalQty = 0;
    groups.forEach((group, gIdx) => {
      totalQty += group.qty;
      if (gIdx > 0) text += separator;
      // Qty + nama: 2x proporsional & tebal; nama panjang dibungkus ke baris
      // berikut (setengah lebar kertas) alih-alih dipadatkan jadi huruf kurus.
      // Kertas 80mm: baris lanjutan menjorok sejajar nama (hanging indent)
      // agar tidak terbaca sebagai menu baru. Kertas 58mm terlalu sempit
      // (16 kolom di ukuran 2x), jadi tanpa menjorok; tiap menu tetap
      // diawali "Nx" dan dipisah garis.
      const qtyLabel = config.paperSize === '80mm' ? `${group.qty}x ` : '';
      const nameLines = wrap(`${group.qty}x ${group.name}`, '', halfWidth).replace(/\n$/, '').split('\n');
      const nameBlock = [nameLines[0], ...wrap(nameLines.slice(1).join(' '), ' '.repeat(qtyLabel.length), halfWidth).replace(/\n$/, '').split('\n').filter(Boolean)].join('\n') + '\n';
      text += SIZE_2X + BOLD_ON + nameBlock + BOLD_OFF + SIZE_NORMAL;
      const multi = group.variants.length > 1;
      group.variants.forEach((variant, vIdx) => {
        const indent = multi ? '      ' : '    ';
        if (multi) text += BOLD_ON + wrap(`[${String.fromCharCode(65 + (vIdx % 26))}] ${variant.qty}x`, '  ') + BOLD_OFF;
        if (!takeAway.all && isTakeAwayNote(variant.notes)) {
          text += indent + INV_ON + BOLD_ON + ' TAKE AWAY ' + BOLD_OFF + INV_OFF + '\n';
        }
        variant.condiments.forEach((line) => { text += wrap(`- ${line}`, indent); });
        if (variant.notes) {
          // Catatan disorot inverse supaya tidak terlewat dan jelas saat audit.
          text += INV_ON + BOLD_ON + wrap(` CATATAN: ${variant.notes} `, indent) + BOLD_OFF + INV_OFF;
        }
      });
    });
    text += heavySeparator;
    text += BOLD_ON + wrap(`TOTAL ITEM: ${totalQty}  (${groups.length} menu)`) + BOLD_OFF;

    if (order.notes) {
      text += INV_ON + BOLD_ON + wrap(` CATATAN PESANAN: ${order.notes} `) + BOLD_OFF + INV_OFF;
    }
    text += `${separator}\n\n` + LINE_DEFAULT;
    if (config.paperSize === '80mm') text += '\x1D\x56\x41\x03';
    return encoder.encode(text);
  }
}

// Saat halaman kembali terlihat / mendapat fokus / internet pulih, coba sambung
// ulang printer. Ini kunci agar setelah beralih ke ShopeeFood/Grab lalu kembali
// ke POS, printer otomatis tersambung kembali (dalam batas Web BLE PWA).
if (typeof window !== 'undefined') {
  const resume = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      BluetoothPrinterService.resumeReconnect();
    }
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
}
