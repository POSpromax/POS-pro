import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBalanceSheet,
  buildIncomeStatement,
  buildTrialBalance,
  computeBalances,
  type Account,
  type AccountingData,
} from '../src/utils/accountingCalculations';

const SAMPLE_COA: Account[] = [
  { id: 'a1', code: '1-1000', name: 'Kas', type: 'ASSET', normalBalance: 'DEBIT', isActive: true, isSystem: true, sortOrder: 1 },
  { id: 'a2', code: '2-1000', name: 'Hutang Usaha', type: 'LIABILITY', normalBalance: 'CREDIT', isActive: true, isSystem: true, sortOrder: 2 },
  { id: 'a3', code: '3-1000', name: 'Modal Pemilik', type: 'EQUITY', normalBalance: 'CREDIT', isActive: true, isSystem: true, sortOrder: 3 },
  { id: 'a4', code: '4-1000', name: 'Pendapatan Penjualan', type: 'REVENUE', normalBalance: 'CREDIT', isActive: true, isSystem: true, sortOrder: 4 },
  { id: 'a5', code: '5-1000', name: 'Beban Operasional', type: 'EXPENSE', normalBalance: 'DEBIT', isActive: true, isSystem: true, sortOrder: 5 },
];

const SAMPLE_DATA: AccountingData = {
  canManage: true,
  period: '2026-12',
  from: '2026-12-01',
  to: '2026-12-31',
  coa: SAMPLE_COA,
  // Saldo bawaan bulan-bulan sebelumnya: Kas Rp 10.000.000, Modal Rp 10.000.000
  openingBalances: [
    { accountCode: '1-1000', debit: 10_000_000, credit: 0 },
    { accountCode: '3-1000', debit: 0, credit: 10_000_000 },
  ],
  entries: [
    // 2026-12-05: Penjualan Rp 2.000.000
    {
      id: 'e1',
      entryDate: '2026-12-05',
      reference: 'SLS-01',
      description: 'Penjualan 5 Des',
      source: 'SALES',
      status: 'POSTED',
      createdAt: '2026-12-05T10:00:00Z',
      lines: [
        { id: 'l1', accountCode: '1-1000', debit: 2_000_000, credit: 0 },
        { id: 'l2', accountCode: '4-1000', debit: 0, credit: 2_000_000 },
      ],
    },
    // 2026-12-12: Beban Rp 500.000
    {
      id: 'e2',
      entryDate: '2026-12-12',
      reference: 'EXP-01',
      description: 'Belanja Bahan 12 Des',
      source: 'EXPENSE',
      status: 'POSTED',
      createdAt: '2026-12-12T10:00:00Z',
      lines: [
        { id: 'l3', accountCode: '5-1000', debit: 500_000, credit: 0 },
        { id: 'l4', accountCode: '1-1000', debit: 0, credit: 500_000 },
      ],
    },
    // 2026-12-20: Penjualan Rp 3.000.000 (di luar rentang 2026-12-01..2026-12-15)
    {
      id: 'e3',
      entryDate: '2026-12-20',
      reference: 'SLS-02',
      description: 'Penjualan 20 Des',
      source: 'SALES',
      status: 'POSTED',
      createdAt: '2026-12-20T10:00:00Z',
      lines: [
        { id: 'l5', accountCode: '1-1000', debit: 3_000_000, credit: 0 },
        { id: 'l6', accountCode: '4-1000', debit: 0, credit: 3_000_000 },
      ],
    },
    // Entri VOID harus diabaikan di semua mode
    {
      id: 'e4',
      entryDate: '2026-12-10',
      reference: 'VOID-01',
      description: 'Jurnal dibatalkan',
      source: 'MANUAL',
      status: 'VOID',
      createdAt: '2026-12-10T10:00:00Z',
      lines: [
        { id: 'l7', accountCode: '1-1000', debit: 99_000_000, credit: 0 },
        { id: 'l8', accountCode: '4-1000', debit: 0, credit: 99_000_000 },
      ],
    },
  ],
};

test('buildTrialBalance PERIOD mengisolasi mutasi bulan terpilih tanpa saldo awal bulan lalu', () => {
  const balances = computeBalances(SAMPLE_DATA, { from: '2026-12-01', to: '2026-12-31' });

  const periodTb = buildTrialBalance(balances, 'PERIOD');
  assert.equal(periodTb.isBalanced, true);
  // Khusus Des: Kas +4.5jt, Beban +0.5jt, Pendapatan 5jt -> Total Debit = Total Kredit = 5jt
  assert.equal(periodTb.totalDebit, 5_000_000);
  assert.equal(periodTb.totalCredit, 5_000_000);
  assert.equal(periodTb.rows.find((r) => r.account.code === '3-1000'), undefined);

  const cumulativeTb = buildTrialBalance(balances, 'CUMULATIVE');
  assert.equal(cumulativeTb.isBalanced, true);
  // Kumulatif: Kas 14.5jt, Beban 0.5jt = 15jt; Modal 10jt, Pendapatan 5jt = 15jt
  assert.equal(cumulativeTb.totalDebit, 15_000_000);
  assert.equal(cumulativeTb.totalCredit, 15_000_000);
  assert.equal(cumulativeTb.rows.find((r) => r.account.code === '3-1000')?.credit, 10_000_000);
});

test('buildBalanceSheet PERIOD vs CUMULATIVE keduanya seimbang', () => {
  const balances = computeBalances(SAMPLE_DATA, { from: '2026-12-01', to: '2026-12-31' });

  const periodBs = buildBalanceSheet(balances, 'PERIOD');
  assert.equal(periodBs.isBalanced, true);
  assert.equal(periodBs.totalAssets, 4_500_000);
  assert.equal(periodBs.totalEquityBase, 0);
  assert.equal(periodBs.cumulativeNetIncome, 4_500_000);
  assert.equal(periodBs.totalEquity, 4_500_000);

  const cumulativeBs = buildBalanceSheet(balances, 'CUMULATIVE');
  assert.equal(cumulativeBs.isBalanced, true);
  assert.equal(cumulativeBs.totalAssets, 14_500_000);
  assert.equal(cumulativeBs.totalEquityBase, 10_000_000);
  assert.equal(cumulativeBs.cumulativeNetIncome, 4_500_000);
  assert.equal(cumulativeBs.totalEquity, 14_500_000);
});

test('filter rentang tanggal kalender (from..to) membatasi Laba Rugi dan Neraca Saldo PERIOD secara ketat', () => {
  const balances = computeBalances(SAMPLE_DATA, { from: '2026-12-01', to: '2026-12-15' });

  const income = buildIncomeStatement(balances);
  assert.equal(income.totalRevenue, 2_000_000);
  assert.equal(income.totalExpense, 500_000);
  assert.equal(income.netIncome, 1_500_000);

  const periodTb = buildTrialBalance(balances, 'PERIOD');
  assert.equal(periodTb.isBalanced, true);
  assert.equal(periodTb.totalDebit, 2_000_000);
  assert.equal(periodTb.totalCredit, 2_000_000);

  const periodBs = buildBalanceSheet(balances, 'PERIOD');
  assert.equal(periodBs.isBalanced, true);
  assert.equal(periodBs.totalAssets, 1_500_000);
  assert.equal(periodBs.cumulativeNetIncome, 1_500_000);
});
