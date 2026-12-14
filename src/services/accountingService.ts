import { getSupabase } from '../lib/supabase';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export type NormalBalance = 'DEBIT' | 'CREDIT';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  normalBalance: NormalBalance;
  parentCode?: string;
  isActive: boolean;
  isSystem: boolean;
  sortOrder: number;
}

export interface JournalLine {
  id: string;
  accountCode: string;
  debit: number;
  credit: number;
  memo?: string;
}

export interface JournalEntry {
  id: string;
  entryDate: string;
  reference: string;
  description: string;
  source: string;
  sourceId?: string;
  status: 'POSTED' | 'VOID';
  createdAt: string;
  lines: JournalLine[];
}

export interface OpeningBalance {
  accountCode: string;
  debit: number;
  credit: number;
}

export interface AccountingData {
  canManage: boolean;
  period: string;
  consolidated?: boolean;
  branches?: Array<{ id: string; name: string }>;
  coa: Account[];
  entries: JournalEntry[];
  openingBalances: OpeningBalance[];
  // Nilai persediaan bahan baku dari stok dapur NYATA, disinkronkan otomatis.
  // Buku besar tidak pernah mencatat persediaan karena pembelian langsung
  // dibebankan ke HPP; angka ini yang membuat asetnya tetap tampil.
  inventoryAsset?: number;
}

// ── HTTP ──────────────────────────────────────────────────────────────────────

async function requestAccounting(method: string, body: Record<string, unknown>): Promise<any> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sesi telah berakhir');
  const query = method === 'GET' ? `?${new URLSearchParams(body as Record<string, string>).toString()}` : '';
  const response = await fetch(`/api/accounting${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Operasi akuntansi gagal');
  return payload;
}

export const loadAccounting = (branchId: string, period: string, scope?: 'ALL'): Promise<AccountingData> =>
  requestAccounting('GET', { branchId, period, ...(scope ? { scope } : {}) });

export interface JournalRecommendation {
  id: string;
  kind: 'SALES' | 'MERCHANT_SALES' | 'EXPENSE' | 'INCOME' | 'PAYROLL' | 'STAFF_MEAL' | 'INVENTORY';
  source: string;
  sourceId: string;
  date: string;
  title: string;
  amount: number;
  merchantChannel?: 'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD';
  orderCount?: number;
  /** Cabang asal rekomendasi (mode Semua Cabang). */
  branchId?: string;
  branchName?: string;
  lines: Array<{ code: string; debit: number; credit: number }>;
}

export interface DismissedRecommendation {
  sourceId: string;
  kind: string;
  title: string;
  amount: number;
  date?: string;
  dismissedAt: string;
  /** true = disembunyikan dari riwayat, tetapi masih menahan rekomendasi. */
  archived?: boolean;
  branchId?: string;
  branchName?: string;
}

export interface RecommendationBranchDiagnostics {
  branchId: string;
  branchName: string;
  paidOrders?: number;
  expenses?: number;
  payrollStaff?: number;
  postedSources?: number;
  dismissedSources?: number;
  salesDays?: number;
  salesRecommendations?: number;
  salesJournaled?: number;
  salesDismissed?: number;
  offlineSalesDays?: number;
  offlineSalesRecommendations?: number;
  offlineSalesJournaled?: number;
  offlineSalesDismissed?: number;
  merchantSalesDays?: number;
  merchantSalesRecommendations?: number;
  merchantSalesJournaled?: number;
  merchantSalesDismissed?: number;
  coaAccounts?: number;
}

export interface RecommendationDiagnostics {
  paidOrders?: number;
  expenses?: number;
  payrollStaff?: number;
  postedSources?: number;
  dismissedSources?: number;
  salesDays?: number;
  salesRecommendations?: number;
  salesJournaled?: number;
  salesDismissed?: number;
  perBranch?: RecommendationBranchDiagnostics[];
}

export const loadRecommendations = (branchId: string, period: string, scope?: 'ALL'): Promise<{
  period: string;
  scope?: 'ALL' | 'BRANCH';
  recommendations: JournalRecommendation[];
  dismissed?: DismissedRecommendation[];
  diagnostics?: RecommendationDiagnostics;
}> => requestAccounting('GET', { branchId, period, view: 'recommendations', ...(scope ? { scope } : {}) });

// Pengabaian disimpan di server, bukan di memori komponen: memuat ulang halaman
// tidak boleh memunculkan kembali rekomendasi yang sudah ditolak.
export const dismissRecommendation = (
  branchId: string,
  rec: Pick<JournalRecommendation, 'sourceId' | 'kind' | 'title' | 'amount' | 'date'>,
): Promise<{ ok: boolean }> => requestAccounting('POST', {
  branchId, action: 'DISMISS_RECOMMENDATION',
  sourceId: rec.sourceId, kind: rec.kind, title: rec.title, amount: rec.amount, date: rec.date,
});

// Hapus dari RIWAYAT saja: rekomendasinya tetap tertahan, hanya tidak lagi
// ditampilkan. Berbeda dari restoreRecommendation yang memunculkannya kembali.
export const archiveDismissal = (branchId: string, sourceId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, action: 'ARCHIVE_DISMISSAL', sourceId });

export const restoreRecommendation = (branchId: string, sourceId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, action: 'RESTORE_RECOMMENDATION', sourceId });

export const seedChartOfAccounts = (branchId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, action: 'SEED_COA' });

export const createJournalEntry = (payload: {
  branchId: string;
  entryDate: string;
  description: string;
  reference?: string;
  source?: string;
  sourceId?: string;
  lines: Array<{ code: string; debit: number; credit: number; memo?: string }>;
}): Promise<{ ok: boolean; entryId: string }> =>
  requestAccounting('POST', { ...payload, action: 'CREATE_ENTRY' });

export const voidJournalEntry = (branchId: string, entryId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, entryId, action: 'VOID_ENTRY' });

export const updateJournalEntry = (payload: {
  branchId: string;
  entryId: string;
  entryDate: string;
  description: string;
  reference?: string;
  lines: Array<{ code: string; debit: number; credit: number; memo?: string }>;
}): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { ...payload, action: 'UPDATE_ENTRY' });

export const deleteJournalEntry = (branchId: string, entryId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, entryId, action: 'DELETE_ENTRY' });

export const saveAccount = (branchId: string, account: {
  id?: string; code: string; name: string; type: AccountType; normalBalance?: NormalBalance;
}): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, account, action: 'SAVE_ACCOUNT' });

export const deleteAccount = (branchId: string, accountId: string): Promise<{ ok: boolean }> =>
  requestAccounting('POST', { branchId, accountId, action: 'DELETE_ACCOUNT' });

// ── Perhitungan (murni, dari data yang sudah diambil) ─────────────────────────

export interface AccountBalance {
  account: Account;
  openingDebit: number;
  openingCredit: number;
  periodDebit: number;
  periodCredit: number;
  asOfDebit: number;
  asOfCredit: number;
  // Saldo bersih searah saldo normal akun (selalu >= 0 pada kondisi wajar).
  asOfNet: number;
  periodNet: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Menggabungkan COA + saldo awal + mutasi periode menjadi saldo per akun.
 * Baris jurnal berstatus VOID diabaikan.
 */
// Rentang tanggal opsional untuk seluruh laporan. Format YYYY-MM-DD.
export interface BalanceRange { from: string; to: string }

export function computeBalances(data: AccountingData, range?: BalanceRange): AccountBalance[] {
  const opening = new Map<string, { debit: number; credit: number }>();
  data.openingBalances.forEach((row) => opening.set(row.accountCode, { debit: row.debit, credit: row.credit }));

  // DUA akumulator, karena dua jenis laporan menuntut cakupan berbeda:
  //   period -> hanya entri DI DALAM rentang. Dipakai Laba Rugi, yang memang
  //             melaporkan mutasi selama satu periode.
  //   asOf   -> semua entri SAMPAI tanggal akhir. Dipakai Neraca dan Neraca
  //             Saldo, yang melaporkan saldo kumulatif per tanggal tertentu.
  // Memakai satu akumulator untuk keduanya membuat neraca salah: saldo kas per
  // 9 September harus memuat seluruh transaksi sampai tanggal itu, bukan hanya
  // transaksi minggu ini.
  const period = new Map<string, { debit: number; credit: number }>();
  const asOf = new Map<string, { debit: number; credit: number }>();
  const add = (map: Map<string, { debit: number; credit: number }>, code: string, debit: number, credit: number) => {
    const bucket = map.get(code) || { debit: 0, credit: 0 };
    bucket.debit += debit;
    bucket.credit += credit;
    map.set(code, bucket);
  };
  data.entries.forEach((entry) => {
    if (entry.status === 'VOID') return;
    const inRange = !range || (entry.entryDate >= range.from && entry.entryDate <= range.to);
    const upToCutoff = !range || entry.entryDate <= range.to;
    entry.lines.forEach((line) => {
      if (inRange) add(period, line.accountCode, line.debit, line.credit);
      if (upToCutoff) add(asOf, line.accountCode, line.debit, line.credit);
    });
  });

  // Persediaan SENGAJA tidak lagi disuntikkan ke saldo akun mana pun.
  // Percobaan sebelumnya mengkreditkan nilainya ke 5-1000 HPP dengan asumsi
  // pembelian bahan dibebankan ke sana. Asumsi itu SALAH: pembelian dicatat ke
  // akun beban tersendiri (Beban Persediaan Bahan Baku, Beban Daging, dan
  // sejenisnya), sehingga kredit ke HPP tidak berdasar dan membuat HPP menjadi
  // minus puluhan juta serta total beban negatif.
  //
  // Nilai persediaan kini disajikan sebagai ANGKA INFORMASI terpisah, di luar
  // buku besar, supaya laba-rugi dan neraca saldo tetap murni berasal dari jurnal.

  return data.coa.map((account) => {
    const o = opening.get(account.code) || { debit: 0, credit: 0 };
    const p = period.get(account.code) || { debit: 0, credit: 0 };
    // Saldo kumulatif memakai akumulator asOf, BUKAN period: saldo per tanggal
    // harus memuat seluruh transaksi sebelum rentang, bukan hanya di dalamnya.
    const c = asOf.get(account.code) || { debit: 0, credit: 0 };
    const asOfDebit = round2(o.debit + c.debit);
    const asOfCredit = round2(o.credit + c.credit);
    const netDebit = asOfDebit - asOfCredit;
    const periodNetDebit = p.debit - p.credit;
    // Searah arah NATURAL TIPE akun (bukan saldo normal akun), supaya akun kontra
    // seperti Prive (tipe EQUITY tapi saldo normal debit) benar-benar MENGURANGI
    // total modal di neraca. Aset/Beban = debit-natural; Kewajiban/Modal/Pendapatan
    // = kredit-natural.
    const debitNatural = account.type === 'ASSET' || account.type === 'EXPENSE';
    const sign = debitNatural ? 1 : -1;
    return {
      account,
      openingDebit: o.debit,
      openingCredit: o.credit,
      periodDebit: p.debit,
      periodCredit: p.credit,
      asOfDebit,
      asOfCredit,
      asOfNet: round2(sign * netDebit),
      periodNet: round2(sign * periodNetDebit),
    };
  });
}

export interface IncomeStatement {
  revenues: AccountBalance[];
  expenses: AccountBalance[];
  totalRevenue: number;
  totalExpense: number;
  netIncome: number;
}

/** Laba-Rugi periode berjalan (memakai mutasi periode, bukan kumulatif). */
export function buildIncomeStatement(balances: AccountBalance[]): IncomeStatement {
  const revenues = balances.filter((b) => b.account.type === 'REVENUE' && (b.periodDebit !== 0 || b.periodCredit !== 0));
  const expenses = balances.filter((b) => b.account.type === 'EXPENSE' && (b.periodDebit !== 0 || b.periodCredit !== 0));
  const totalRevenue = round2(revenues.reduce((sum, b) => sum + b.periodNet, 0));
  const totalExpense = round2(expenses.reduce((sum, b) => sum + b.periodNet, 0));
  return { revenues, expenses, totalRevenue, totalExpense, netIncome: round2(totalRevenue - totalExpense) };
}

export interface BalanceSheet {
  assets: AccountBalance[];
  liabilities: AccountBalance[];
  equity: AccountBalance[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquityBase: number;   // modal + laba ditahan - prive (tanpa laba berjalan)
  cumulativeNetIncome: number; // laba berjalan kumulatif s/d akhir periode
  totalEquity: number;       // totalEquityBase + cumulativeNetIncome
  isBalanced: boolean;
}

/** Neraca per akhir periode (memakai saldo kumulatif as-of). */
export function buildBalanceSheet(balances: AccountBalance[]): BalanceSheet {
  const assets = balances.filter((b) => b.account.type === 'ASSET' && b.asOfNet !== 0);
  const liabilities = balances.filter((b) => b.account.type === 'LIABILITY' && b.asOfNet !== 0);
  const equity = balances.filter((b) => b.account.type === 'EQUITY' && b.asOfNet !== 0);

  const totalAssets = round2(assets.reduce((sum, b) => sum + b.asOfNet, 0));
  const totalLiabilities = round2(liabilities.reduce((sum, b) => sum + b.asOfNet, 0));
  const totalEquityBase = round2(equity.reduce((sum, b) => sum + b.asOfNet, 0));

  // Laba berjalan kumulatif = pendapatan - beban (as-of, belum ditutup ke laba ditahan).
  const cumulativeRevenue = round2(balances.filter((b) => b.account.type === 'REVENUE').reduce((sum, b) => sum + b.asOfNet, 0));
  const cumulativeExpense = round2(balances.filter((b) => b.account.type === 'EXPENSE').reduce((sum, b) => sum + b.asOfNet, 0));
  const cumulativeNetIncome = round2(cumulativeRevenue - cumulativeExpense);

  const totalEquity = round2(totalEquityBase + cumulativeNetIncome);
  return {
    assets,
    liabilities,
    equity,
    totalAssets,
    totalLiabilities,
    totalEquityBase,
    cumulativeNetIncome,
    totalEquity,
    isBalanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.01,
  };
}

export interface TrialBalanceRow {
  account: Account;
  debit: number;   // ditempatkan pada kolom debit bila saldo bersih debit
  credit: number;  // atau kolom kredit bila saldo bersih kredit
}

/** Neraca Saldo (as-of): setiap akun ditempatkan pada kolom sesuai saldo bersih. */
export function buildTrialBalance(balances: AccountBalance[]): {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const rows: TrialBalanceRow[] = [];
  let totalDebit = 0;
  let totalCredit = 0;
  balances.forEach((b) => {
    const netDebit = round2(b.asOfDebit - b.asOfCredit);
    if (netDebit === 0) return;
    if (netDebit > 0) {
      rows.push({ account: b.account, debit: netDebit, credit: 0 });
      totalDebit = round2(totalDebit + netDebit);
    } else {
      rows.push({ account: b.account, debit: 0, credit: -netDebit });
      totalCredit = round2(totalCredit - netDebit);
    }
  });
  return { rows, totalDebit, totalCredit, isBalanced: Math.abs(totalDebit - totalCredit) < 0.01 };
}
