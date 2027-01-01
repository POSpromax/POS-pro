import { getSupabase } from '../lib/supabase';
import type {
  AccountType,
  AccountingData,
  BalanceRange,
  NormalBalance,
} from '../utils/accountingCalculations';

export {
  buildBalanceSheet,
  buildIncomeStatement,
  buildTrialBalance,
  computeBalances,
  type Account,
  type AccountBalance,
  type AccountType,
  type AccountingData,
  type BalanceCalcMode,
  type BalanceRange,
  type BalanceSheet,
  type IncomeStatement,
  type JournalEntry,
  type JournalLine,
  type NormalBalance,
  type OpeningBalance,
  type TrialBalanceRow,
} from '../utils/accountingCalculations';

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

export const loadAccounting = (
  branchId: string,
  period: string,
  scope?: 'ALL',
  range?: BalanceRange,
): Promise<AccountingData> =>
  requestAccounting('GET', {
    branchId,
    period,
    ...(scope ? { scope } : {}),
    ...(range ? { from: range.from, to: range.to } : {}),
  });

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

export const loadRecommendations = (
  branchId: string,
  period: string,
  scope?: 'ALL',
  range?: BalanceRange,
): Promise<{
  period: string;
  from?: string;
  to?: string;
  scope?: 'ALL' | 'BRANCH';
  recommendations: JournalRecommendation[];
  dismissed?: DismissedRecommendation[];
  diagnostics?: RecommendationDiagnostics;
}> => requestAccounting('GET', {
  branchId,
  period,
  view: 'recommendations',
  ...(scope ? { scope } : {}),
  ...(range ? { from: range.from, to: range.to } : {}),
});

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

// ── Perhitungan (murni, diekspor ulang dari ../utils/accountingCalculations) ─
