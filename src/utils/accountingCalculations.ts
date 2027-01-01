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
  from?: string;
  to?: string;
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

// Rentang tanggal opsional untuk seluruh laporan. Format YYYY-MM-DD.
export interface BalanceRange { from: string; to: string }

/**
 * Mode kalkulasi saldo laporan:
 * - `PERIOD`: khusus mutasi pada bulan / rentang tanggal yang dipilih saja (tanpa saldo bawaan bulan lalu).
 * - `CUMULATIVE`: standar akuntansi as-of (saldo awal bulan-bulan sebelumnya + mutasi s/d tanggal akhir).
 */
export type BalanceCalcMode = 'PERIOD' | 'CUMULATIVE';

/**
 * Menggabungkan COA + saldo awal + mutasi periode menjadi saldo per akun.
 * Baris jurnal berstatus VOID diabaikan.
 */
export function computeBalances(data: AccountingData, range?: BalanceRange): AccountBalance[] {
  const opening = new Map<string, { debit: number; credit: number }>();
  data.openingBalances.forEach((row) => opening.set(row.accountCode, { debit: row.debit, credit: row.credit }));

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

  return data.coa.map((account) => {
    const o = opening.get(account.code) || { debit: 0, credit: 0 };
    const p = period.get(account.code) || { debit: 0, credit: 0 };
    const c = asOf.get(account.code) || { debit: 0, credit: 0 };
    const asOfDebit = round2(o.debit + c.debit);
    const asOfCredit = round2(o.credit + c.credit);
    const netDebit = asOfDebit - asOfCredit;
    const periodNetDebit = p.debit - p.credit;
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
  totalEquityBase: number;
  cumulativeNetIncome: number;
  totalEquity: number;
  isBalanced: boolean;
}

/**
 * Neraca:
 * - `CUMULATIVE`: posisi kumulatif per akhir periode (saldo awal + mutasi s/d tanggal akhir).
 * - `PERIOD`: perubahan bersih khusus periode/rentang terpilih saja (tetap seimbang Aset = Kewajiban + Modal + Laba Periode).
 */
export function buildBalanceSheet(balances: AccountBalance[], mode: BalanceCalcMode = 'CUMULATIVE'): BalanceSheet {
  const val = (b: AccountBalance) => (mode === 'PERIOD' ? b.periodNet : b.asOfNet);
  const assets = balances.filter((b) => b.account.type === 'ASSET' && val(b) !== 0);
  const liabilities = balances.filter((b) => b.account.type === 'LIABILITY' && val(b) !== 0);
  const equity = balances.filter((b) => b.account.type === 'EQUITY' && val(b) !== 0);

  const totalAssets = round2(assets.reduce((sum, b) => sum + val(b), 0));
  const totalLiabilities = round2(liabilities.reduce((sum, b) => sum + val(b), 0));
  const totalEquityBase = round2(equity.reduce((sum, b) => sum + val(b), 0));

  const cumulativeRevenue = round2(balances.filter((b) => b.account.type === 'REVENUE').reduce((sum, b) => sum + val(b), 0));
  const cumulativeExpense = round2(balances.filter((b) => b.account.type === 'EXPENSE').reduce((sum, b) => sum + val(b), 0));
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
  debit: number;
  credit: number;
  periodDebit?: number;
  periodCredit?: number;
}

/**
 * Neraca Saldo:
 * - `CUMULATIVE`: saldo bersih kumulatif (as-of) per akhir periode.
 * - `PERIOD`: khusus mutasi pada bulan/rentang terpilih saja (tanpa saldo bawaan bulan lalu).
 */
export function buildTrialBalance(balances: AccountBalance[], mode: BalanceCalcMode = 'CUMULATIVE'): {
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
} {
  const rows: TrialBalanceRow[] = [];
  let totalDebit = 0;
  let totalCredit = 0;
  balances.forEach((b) => {
    const netDebit = mode === 'PERIOD'
      ? round2(b.periodDebit - b.periodCredit)
      : round2(b.asOfDebit - b.asOfCredit);
    if (netDebit === 0) return;
    if (netDebit > 0) {
      rows.push({ account: b.account, debit: netDebit, credit: 0, periodDebit: b.periodDebit, periodCredit: b.periodCredit });
      totalDebit = round2(totalDebit + netDebit);
    } else {
      rows.push({ account: b.account, debit: 0, credit: -netDebit, periodDebit: b.periodDebit, periodCredit: b.periodCredit });
      totalCredit = round2(totalCredit - netDebit);
    }
  });
  return { rows, totalDebit, totalCredit, isBalanced: Math.abs(totalDebit - totalCredit) < 0.01 };
}
