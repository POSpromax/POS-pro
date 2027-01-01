import { jakartaDateKey } from '../../utils/jakartaDate';
import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen, Plus, Trash2, Scale, TrendingUp, Wallet, Layers, Loader2, CalendarDays,
  CheckCircle2, AlertTriangle, RotateCcw, FileText, Sparkles, Pencil, X, ArrowUpDown,
} from 'lucide-react';
import {
  loadAccounting, seedChartOfAccounts, createJournalEntry, updateJournalEntry, deleteJournalEntry,
  saveAccount, deleteAccount,
  loadRecommendations,
  dismissRecommendation,
  restoreRecommendation,
  archiveDismissal,
  type DismissedRecommendation,
  type RecommendationDiagnostics,
  computeBalances, buildIncomeStatement, buildBalanceSheet, buildTrialBalance,
  type BalanceRange, type BalanceCalcMode,
  type AccountingData, type Account, type AccountType, type JournalRecommendation, type JournalEntry,
} from '../../services/accountingService';

interface Props {
  currentBranch: { id: string; name: string };
  activeUser: { role: string; name?: string };
  onShowToast?: (title: string, message: string) => void;
}

type Tab = 'RECOMMEND' | 'JOURNAL' | 'LEDGER' | 'TRIAL' | 'INCOME' | 'BALANCE' | 'COA';

interface DraftLine {
  code: string;
  debit: number;
  credit: number;
  memo: string;
}

const rp = (n: number) => `Rp ${Math.round(n).toLocaleString('id-ID')}`;
const todayKey = () => jakartaDateKey();
const currentMonth = () => jakartaDateKey().slice(0, 7);
const monthRangeBounds = (ym: string): BalanceRange => {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    from: `${y}-${String(m).padStart(2, '0')}-01`,
    to: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
  };
};
const shiftDays = (dateKey: string, delta: number) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
};
const emptyLine = (): DraftLine => ({ code: '', debit: 0, credit: 0, memo: '' });

const TYPE_LABEL: Record<Account['type'], string> = {
  ASSET: 'Aset',
  LIABILITY: 'Kewajiban',
  EQUITY: 'Modal',
  REVENUE: 'Pendapatan',
  EXPENSE: 'Beban',
};

export function AccountingJournalView({ currentBranch, activeUser, onShowToast }: Props) {
  const canManage = ['SUPER_OWNER', 'OWNER', 'MANAGER', 'ADMIN'].includes(activeUser.role);
  const [tab, setTab] = useState<Tab>('JOURNAL');
  const [filterMode, setFilterMode] = useState<'MONTH' | 'CUSTOM'>('MONTH');
  const [period, setPeriod] = useState(currentMonth);
  const [customFrom, setCustomFrom] = useState(() => monthRangeBounds(currentMonth()).from);
  const [customTo, setCustomTo] = useState(() => todayKey());
  // Mode hitung saldo: PERIOD = khusus menghitung bulan/rentang terpilih saja (default),
  // CUMULATIVE = membawa saldo awal bulan-bulan sebelumnya s/d tanggal akhir.
  const [calcMode, setCalcMode] = useState<BalanceCalcMode>('PERIOD');
  const [sortOrder, setSortOrder] = useState<'DESC' | 'ASC'>('DESC');

  const activeRange = useMemo<BalanceRange>(() => {
    if (filterMode === 'MONTH') return monthRangeBounds(period);
    const from = customFrom || todayKey();
    const to = customTo || from;
    return from <= to ? { from, to } : { from: to, to: from };
  }, [filterMode, period, customFrom, customTo]);
  const apiRange = filterMode === 'CUSTOM' ? activeRange : undefined;

  // KONSOLIDASI: lihat seluruh cabang (baca saja). Membuat/mengedit jurnal tetap
  // pada cabang aktif agar pencatatan tidak salah tempat.
  const [scopeAll, setScopeAll] = useState(false);
  const [data, setData] = useState<AccountingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [seeding, setSeeding] = useState(false);

  // Form jurnal (buat baru / edit)
  const [showForm, setShowForm] = useState(false);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [entryDate, setEntryDate] = useState(todayKey());
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(), emptyLine()]);
  const [saving, setSaving] = useState(false);

  const [ledgerCode, setLedgerCode] = useState('');

  // Rekomendasi posting otomatis (perlu konfirmasi/penyesuaian).
  const [recs, setRecs] = useState<JournalRecommendation[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [recDiagnostics, setRecDiagnostics] = useState<RecommendationDiagnostics | null>(null);
  // Riwayat pengabaian datang dari SERVER, bukan state lokal: sebelumnya cukup
  // memuat ulang halaman untuk memunculkan kembali rekomendasi yang sudah ditolak.
  const [dismissedHistory, setDismissedHistory] = useState<DismissedRecommendation[]>([]);
  const [showDismissed, setShowDismissed] = useState(false);
  const [postingId, setPostingId] = useState<string | null>(null);

  const loadRecs = async () => {
    if (!currentBranch.id) return;
    setRecLoading(true);
    try {
      const result = await loadRecommendations(currentBranch.id, period, scopeAll ? 'ALL' : undefined, apiRange);
      setRecs(result.recommendations);
      setDismissedHistory(result.dismissed || []);
      setRecDiagnostics(result.diagnostics || null);
    } catch (err) {
      onShowToast?.('Rekomendasi Gagal', err instanceof Error ? err.message : 'Rekomendasi tidak dapat dimuat.');
    } finally {
      setRecLoading(false);
    }
  };

  const dismissRec = async (rec: JournalRecommendation) => {
    try {
      // Cabang asal rekomendasi, bukan cabang yang sedang aktif (mode Semua Cabang).
      await dismissRecommendation(rec.branchId || currentBranch.id, rec);
      await loadRecs();
    } catch (err) {
      onShowToast?.('Gagal Mengabaikan', err instanceof Error ? err.message : 'Rekomendasi tidak dapat diabaikan.');
    }
  };

  const archiveDismissed = async (branchId: string, sourceId: string) => {
    try {
      await archiveDismissal(branchId || currentBranch.id, sourceId);
      await loadRecs();
    } catch (err) {
      onShowToast?.('Gagal Menghapus Riwayat', err instanceof Error ? err.message : 'Riwayat tidak dapat dihapus.');
    }
  };

  const restoreRec = async (branchId: string, sourceId: string) => {
    try {
      await restoreRecommendation(branchId || currentBranch.id, sourceId);
      await loadRecs();
      onShowToast?.('Rekomendasi Dipanggil Kembali', 'Rekomendasi muncul lagi di daftar bila data sumbernya masih ada.');
    } catch (err) {
      onShowToast?.('Gagal Memanggil Kembali', err instanceof Error ? err.message : 'Rekomendasi tidak dapat dipulihkan.');
    }
  };

  // Pulihkan semua HANYA untuk rentang periode yang sedang dibuka dan item yang tidak
  // diarsipkan. Tanpa filter ini, satu klik memunculkan kembali rekomendasi
  // bulan-bulan lama yang sudah sengaja ditolak.
  const restorableDismissals = dismissedHistory.filter((item) => {
    if (item.archived) return false;
    if (item.date) return item.date >= activeRange.from && item.date <= activeRange.to;
    return Boolean(item.sourceId.includes(period));
  });

  /** Pulihkan semua riwayat pengabaian pada periode ini (tanpa arsip). */
  const restoreAllDismissed = async () => {
    if (!restorableDismissals.length) return;
    try {
      // Kirim bergelombang agar tidak membanjiri server saat riwayat panjang.
      for (let index = 0; index < restorableDismissals.length; index += 5) {
        const chunk = restorableDismissals.slice(index, index + 5);
        await Promise.all(chunk.map((item) => restoreRecommendation(item.branchId || currentBranch.id, item.sourceId)));
      }
      await loadRecs();
      onShowToast?.('Rekomendasi Dipulihkan', `${restorableDismissals.length} rekomendasi periode ${period} dikembalikan ke daftar.`);
    } catch (err) {
      onShowToast?.('Sebagian Gagal Dipulihkan', err instanceof Error ? err.message : 'Coba lagi.');
      await loadRecs();
    }
  };

  const confirmRec = async (rec: JournalRecommendation, override: { lines: Array<{ code: string; debit: number; credit: number }>; entryDate: string; description: string }) => {
    const cleaned = override.lines.filter((l) => l.code && (l.debit > 0 || l.credit > 0));
    const totalDebit = cleaned.reduce((s, l) => s + l.debit, 0);
    const totalCredit = cleaned.reduce((s, l) => s + l.credit, 0);
    if (cleaned.length < 2 || Math.round(totalDebit * 100) !== Math.round(totalCredit * 100)) {
      onShowToast?.('Tidak Seimbang', 'Total debit harus sama dengan kredit sebelum posting.');
      return;
    }
    // Mode Semua Cabang: posting harus masuk ke cabang asal rekomendasi.
    const targetBranchId = rec.branchId || currentBranch.id;
    setPostingId(rec.id);
    try {
      await createJournalEntry({
        branchId: targetBranchId,
        entryDate: override.entryDate,
        description: override.description,
        source: rec.source,
        sourceId: rec.sourceId,
        lines: cleaned,
      });
      onShowToast?.('Diposting', `${rec.title} masuk ke jurnal.`);
      setRecs((current) => current.filter((r) => r.id !== rec.id));
      await refresh();
    } catch (err) {
      onShowToast?.('Posting Gagal', err instanceof Error ? err.message : 'Rekomendasi gagal diposting.');
    } finally {
      setPostingId(null);
    }
  };

  const refresh = async () => {
    if (!currentBranch.id) return;
    setLoading(true);
    setError('');
    try {
      const result = await loadAccounting(currentBranch.id, period, scopeAll ? 'ALL' : undefined, apiRange);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Data akuntansi gagal dimuat');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentBranch.id, period, scopeAll, filterMode, activeRange.from, activeRange.to]);

  useEffect(() => {
    if (tab === 'RECOMMEND' && data && data.coa.length > 0) void loadRecs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, currentBranch.id, period, scopeAll, filterMode, activeRange.from, activeRange.to, data?.coa.length]);

  const activeAccounts = useMemo(
    () => (data?.coa || []).filter((a) => a.isActive).sort((a, b) => a.code.localeCompare(b.code)),
    [data],
  );
  const dateRange = activeRange;
  const balances = useMemo(() => (data ? computeBalances(data, dateRange) : []), [data, dateRange]);
  const income = useMemo(() => buildIncomeStatement(balances), [balances]);
  const sheet = useMemo(() => buildBalanceSheet(balances, calcMode), [balances, calcMode]);
  const trial = useMemo(() => buildTrialBalance(balances, calcMode), [balances, calcMode]);

  const applyQuickPreset = (preset: 'THIS_MONTH' | 'LAST_MONTH' | 'LAST_7' | 'TODAY') => {
    const today = todayKey();
    if (preset === 'THIS_MONTH') {
      const ym = today.slice(0, 7);
      setFilterMode('MONTH');
      setPeriod(ym);
      const b = monthRangeBounds(ym);
      setCustomFrom(b.from);
      setCustomTo(b.to);
      return;
    }
    if (preset === 'LAST_MONTH') {
      const [y, m] = today.slice(0, 7).split('-').map(Number);
      const prev = new Date(Date.UTC(y, m - 2, 1));
      const ym = prev.toISOString().slice(0, 7);
      setFilterMode('MONTH');
      setPeriod(ym);
      const b = monthRangeBounds(ym);
      setCustomFrom(b.from);
      setCustomTo(b.to);
      return;
    }
    if (preset === 'LAST_7') {
      setFilterMode('CUSTOM');
      setCustomFrom(shiftDays(today, -6));
      setCustomTo(today);
      return;
    }
    setFilterMode('CUSTOM');
    setCustomFrom(today);
    setCustomTo(today);
  };

  const totalDebit = lines.reduce((sum, l) => sum + (Number(l.debit) || 0), 0);
  const totalCredit = lines.reduce((sum, l) => sum + (Number(l.credit) || 0), 0);
  const balanced = Math.round(totalDebit * 100) === Math.round(totalCredit * 100) && totalDebit > 0;

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await seedChartOfAccounts(currentBranch.id);
      onShowToast?.('Bagan Akun Siap', 'Bagan akun standar UMKM F&B berhasil dibuat untuk outlet ini.');
      await refresh();
    } catch (err) {
      onShowToast?.('Gagal', err instanceof Error ? err.message : 'Bagan akun gagal disiapkan.');
    } finally {
      setSeeding(false);
    }
  };

  const setLine = (index: number, patch: Partial<DraftLine>) => {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  };

  const submitEntry = async () => {
    const cleaned = lines
      .map((l) => ({ code: l.code, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, memo: l.memo.trim() || undefined }))
      .filter((l) => l.code && (l.debit > 0 || l.credit > 0));
    if (cleaned.length < 2) {
      onShowToast?.('Jurnal Belum Lengkap', 'Isi minimal 2 baris dengan akun dan nominal.');
      return;
    }
    if (!balanced) {
      onShowToast?.('Tidak Seimbang', 'Total debit harus sama dengan total kredit.');
      return;
    }
    setSaving(true);
    try {
      if (editingEntryId) {
        await updateJournalEntry({ branchId: currentBranch.id, entryId: editingEntryId, entryDate, description, reference: reference || undefined, lines: cleaned });
        onShowToast?.('Jurnal Diperbarui', 'Perubahan ayat jurnal tersimpan.');
      } else {
        await createJournalEntry({ branchId: currentBranch.id, entryDate, description, reference: reference || undefined, lines: cleaned });
        onShowToast?.('Jurnal Tersimpan', 'Ayat jurnal berhasil dicatat.');
      }
      setEditingEntryId(null);
      setDescription('');
      setReference('');
      setEntryDate(todayKey());
      setLines([emptyLine(), emptyLine()]);
      setShowForm(false);
      await refresh();
    } catch (err) {
      onShowToast?.('Gagal', err instanceof Error ? err.message : 'Jurnal gagal disimpan.');
    } finally {
      setSaving(false);
    }
  };

  const startEditEntry = (entry: JournalEntry) => {
    setEditingEntryId(entry.id);
    setEntryDate(entry.entryDate);
    setDescription(entry.description || '');
    setReference(entry.reference || '');
    setLines(entry.lines.length
      ? entry.lines.map((l) => ({ code: l.accountCode, debit: l.debit, credit: l.credit, memo: l.memo || '' }))
      : [emptyLine(), emptyLine()]);
    setShowForm(true);
  };

  const cancelEdit = () => {
    setEditingEntryId(null);
    setDescription('');
    setReference('');
    setEntryDate(todayKey());
    setLines([emptyLine(), emptyLine()]);
    setShowForm(false);
  };

  const deleteEntry = async (entryId: string) => {
    try {
      await deleteJournalEntry(currentBranch.id, entryId);
      onShowToast?.('Jurnal Dihapus', 'Ayat jurnal dihapus permanen.');
      if (editingEntryId === entryId) cancelEdit();
      await refresh();
      if (tab === 'RECOMMEND') void loadRecs();
    } catch (err) {
      onShowToast?.('Gagal', err instanceof Error ? err.message : 'Jurnal gagal dihapus.');
    }
  };

  if (!canManage) {
    return (
      <div className="ui-surface flex-1 flex items-center justify-center p-8">
        <p className="text-sm font-bold text-[var(--text-tertiary)]">Hanya manajemen yang dapat mengakses akuntansi.</p>
      </div>
    );
  }

  const needsSeed = !loading && !error && data != null && data.coa.length === 0;

  // Server sudah menyaring rekomendasi yang diabaikan, jadi tidak ada penyaring
  // lokal lagi -- satu sumber kebenaran, konsisten di semua perangkat.
  // Urutkan per kelompok: PENDAPATAN lebih dulu, lalu payroll, lalu beban.
  // Sebelumnya kartu beban tanggal terbaru menutupi rekomendasi penjualan yang
  // tanggalnya lebih lama, sehingga pendapatan “seolah hilang”.
  const REC_GROUP_ORDER: Record<string, number> = {
    SALES: 0, MERCHANT_SALES: 0,
    PAYROLL: 1, STAFF_MEAL: 1,
    EXPENSE: 2, INCOME: 2,
    INVENTORY: 3,
  };
  const visibleRecs = useMemo(
    () => [...recs].sort((a, b) => (
      (REC_GROUP_ORDER[a.kind] ?? 9) - (REC_GROUP_ORDER[b.kind] ?? 9)
      || (b.date || '').localeCompare(a.date || '')
    )),
    [recs],
  );
  const tabs: Array<{ id: Tab; label: string; icon: typeof BookOpen }> = [
    { id: 'RECOMMEND', label: 'Rekomendasi', icon: Sparkles },
    { id: 'JOURNAL', label: 'Jurnal Umum', icon: BookOpen },
    { id: 'LEDGER', label: 'Buku Besar', icon: FileText },
    { id: 'TRIAL', label: 'Neraca Saldo', icon: Scale },
    { id: 'INCOME', label: 'Laba Rugi', icon: TrendingUp },
    { id: 'BALANCE', label: 'Neraca', icon: Wallet },
    { id: 'COA', label: 'Bagan Akun', icon: Layers },
  ];

  return (
    <div className="ui-surface flex-1 overflow-y-auto font-sans" style={{ padding: '20px 20px 40px' }}>
      {/* Header */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="ui-stat-label mb-1">Akuntansi · {currentBranch.name}</p>
          <h1 className="text-xl font-black text-[var(--text-primary)]">Jurnal & Pembukuan</h1>
          <p className="mt-1 text-[12px] font-semibold text-[var(--text-secondary)]">
            Pencatatan double-entry: setiap transaksi seimbang debit = kredit.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Lingkup: satu outlet vs konsolidasi kantor pusat (baca saja). */}
          <div className="flex rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-1 text-[11px] font-bold">
            <button type="button" onClick={() => setScopeAll(false)}
              className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${!scopeAll ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>
              Outlet Ini
            </button>
            <button type="button" onClick={() => setScopeAll(true)}
              className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${scopeAll ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}>
              Semua Cabang
            </button>
          </div>
          <button type="button" onClick={() => void refresh()} className="ui-button ui-button-secondary min-h-9 px-3" title="Muat ulang data">
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Panel Filter Kalender & Mode Perhitungan (berlaku serentak untuk SEMUA tab laporan) */}
      <div className="ui-card mb-5 flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {/* Mode Waktu: Per Bulan vs Rentang Tanggal Kalender */}
          <div className="flex rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-1 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setFilterMode('MONTH')}
              className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${filterMode === 'MONTH' ? 'bg-white text-[var(--primary-text)] shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
            >
              Per Bulan
            </button>
            <button
              type="button"
              onClick={() => {
                if (filterMode !== 'CUSTOM') {
                  const b = monthRangeBounds(period);
                  setCustomFrom(b.from);
                  setCustomTo(b.to);
                }
                setFilterMode('CUSTOM');
              }}
              className={`rounded-lg px-3 py-1.5 transition-colors cursor-pointer ${filterMode === 'CUSTOM' ? 'bg-white text-[var(--primary-text)] shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
            >
              Rentang Tanggal
            </button>
          </div>

          {filterMode === 'MONTH' ? (
            <input
              type="month"
              value={period}
              onChange={(e) => {
                const next = e.target.value;
                if (!next) return;
                setPeriod(next);
                const b = monthRangeBounds(next);
                setCustomFrom(b.from);
                setCustomTo(b.to);
              }}
              className="ui-input !min-h-9 w-auto max-w-[175px] font-mono text-[12px] font-bold"
              aria-label="Pilih bulan laporan akuntansi"
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="ui-input !min-h-9 w-auto max-w-[148px] font-mono text-[12px] font-bold"
                aria-label="Tanggal mulai"
              />
              <span className="text-[11px] font-bold text-[var(--text-tertiary)]">s/d</span>
              <input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
                className="ui-input !min-h-9 w-auto max-w-[148px] font-mono text-[12px] font-bold"
                aria-label="Tanggal akhir"
              />
            </div>
          )}

          {/* Pintasan cepat */}
          <div className="flex flex-wrap items-center gap-1">
            {([
              ['THIS_MONTH', 'Bulan Ini'],
              ['LAST_MONTH', 'Bulan Lalu'],
              ['LAST_7', '7 Hari'],
              ['TODAY', 'Hari Ini'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyQuickPreset(key)}
                className="rounded-lg border border-[var(--panel-border)] bg-[var(--surface-secondary)] px-2.5 py-1.5 text-[10.5px] font-bold text-[var(--text-secondary)] transition hover:border-[var(--primary-border)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary-text)] cursor-pointer"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Mode Perhitungan: Khusus Periode vs Kumulatif */}
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--panel-border-light)] pt-2.5 lg:border-t-0 lg:pt-0">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--text-tertiary)]">Hitung Saldo:</span>
          <div className="flex rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-1 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setCalcMode('PERIOD')}
              title="Hanya menghitung transaksi di dalam bulan/rentang tanggal yang dipilih (tidak mencampur saldo bulan lalu)"
              className={`rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${calcMode === 'PERIOD' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
            >
              Khusus Periode
            </button>
            <button
              type="button"
              onClick={() => setCalcMode('CUMULATIVE')}
              title="Menggabungkan saldo bawaan dari bulan sebelumnya ditambah mutasi s/d tanggal akhir"
              className={`rounded-lg px-2.5 py-1 transition-colors cursor-pointer ${calcMode === 'CUMULATIVE' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}`}
            >
              Kumulatif
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="ui-tabs mb-5 flex flex-wrap gap-1 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`ui-tab flex items-center gap-1.5 whitespace-nowrap ${tab === t.id ? 'ui-tab-active' : ''}`}
          >
            <t.icon className="h-3.5 w-3.5" />
            {t.label}
            {t.id === 'RECOMMEND' && visibleRecs.length > 0 && (
              <span className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-red)] px-1 text-[9px] font-black text-white">{visibleRecs.length}</span>
            )}
          </button>
        ))}
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 py-20 text-sm font-bold text-[var(--text-tertiary)]">
          <Loader2 className="h-5 w-5 animate-spin" /> Memuat data akuntansi…
        </div>
      )}

      {!loading && error && (
        <div className="rounded-2xl border border-[var(--accent-red)]/30 bg-[var(--danger-soft)] p-6 text-center">
          <AlertTriangle className="mx-auto mb-2 h-6 w-6 text-[var(--accent-red)]" />
          <p className="text-sm font-bold text-[var(--accent-red)]">{error}</p>
        </div>
      )}

      {needsSeed && (
        <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-8 text-center">
          <Layers className="mx-auto mb-3 h-8 w-8 text-[var(--primary-hover)]" />
          <h3 className="text-base font-bold text-[var(--text-primary)]">Bagan Akun belum disiapkan</h3>
          <p className="mx-auto mt-1 max-w-md text-[12px] font-semibold text-[var(--text-secondary)]">
            Siapkan bagan akun (Chart of Accounts) standar UMKM F&B untuk outlet ini — Kas, Bank/QRIS,
            Persediaan, Pendapatan Penjualan, HPP, Beban Gaji, dan lainnya. Bisa disesuaikan nanti.
          </p>
          <button type="button" disabled={seeding} onClick={() => void handleSeed()} className="ui-button ui-button-primary mx-auto mt-4">
            {seeding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Siapkan Bagan Akun Standar
          </button>
        </div>
      )}

      {!loading && !error && data && data.coa.length > 0 && (
        <>
          {tab === 'RECOMMEND' && data && data.coa.length > 0 && (
            <>
            <RecommendTab
              recs={visibleRecs}
              loading={recLoading}
              accounts={activeAccounts}
              postingId={postingId}
              diagnostics={recDiagnostics}
              dismissedCount={restorableDismissals.length}
              onReload={() => void loadRecs()}
              onConfirm={(rec, override) => void confirmRec(rec, override)}
              onDismiss={(rec) => void dismissRec(rec)}
              onRestoreAll={() => void restoreAllDismissed()}
              otherDismissedCount={dismissedHistory.length - restorableDismissals.length}
            />

              {dismissedHistory.length > 0 && (
                <div className="mt-4 rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-secondary)]/60 p-4">
                  <button
                    type="button"
                    onClick={() => setShowDismissed((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 text-left"
                  >
                    <span className="text-[12px] font-black uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                      Riwayat Diabaikan ({dismissedHistory.length})
                    </span>
                    <span className="text-[11px] font-bold" style={{ color: 'var(--text-tertiary)' }}>
                      {showDismissed ? 'Sembunyikan' : 'Lihat'}
                    </span>
                  </button>
                  <div className="mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => void restoreAllDismissed()}
                      disabled={!restorableDismissals.length}
                      className="ui-button ui-button-secondary min-h-7 px-2.5 text-[10px] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" /> Pulihkan periode ini ({restorableDismissals.length})
                    </button>
                  </div>
                  {showDismissed && (
                    <div className="mt-3 space-y-2">
                      {dismissedHistory.map((item) => (
                        <div key={item.sourceId} className="flex items-center justify-between gap-3 rounded-xl bg-[var(--surface-primary)] px-3 py-2">
                          <div className="min-w-0">
                            <p className="truncate text-[12px] font-bold" style={{ color: 'var(--text-primary)' }}>
                              {item.branchName && <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-black uppercase text-slate-500">{item.branchName}</span>}
                              {item.title}
                              {item.archived && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-black uppercase text-slate-500">diarsipkan</span>}
                            </p>
                            <p className="text-[10px] font-medium" style={{ color: 'var(--text-tertiary)' }}>
                              Rp {item.amount.toLocaleString('id-ID')} · diabaikan {new Date(item.dismissedAt).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void restoreRec(item.branchId || currentBranch.id, item.sourceId)}
                            className="ui-button ui-button-secondary min-h-8 shrink-0 px-3 text-[11px]"
                          >
                            Panggil kembali
                          </button>
                          {!item.archived && (
                            <button
                              type="button"
                              onClick={() => void archiveDismissed(item.branchId || currentBranch.id, item.sourceId)}
                              className="ui-button ui-button-secondary min-h-8 shrink-0 px-2.5 text-[11px]"
                              title="Hapus dari riwayat. Rekomendasi tetap tertahan sampai dipanggil kembali lewat tombol Pulihkan semua."
                            >
                              Arsipkan
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {/* Satu pita periode untuk semua tab laporan, supaya pembaca selalu tahu
              angka di layar itu untuk tanggal berapa dan mode hitungnya apa. */}
          {['JOURNAL', 'LEDGER', 'TRIAL', 'INCOME', 'BALANCE'].includes(tab) && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--panel-border-light)] bg-[var(--surface-secondary)] px-3.5 py-2">
              <div className="flex items-center gap-2">
                <CalendarDays className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
                <span className="text-[11.5px] font-bold text-[var(--text-primary)]">
                  {dateLabel(dateRange, calcMode === 'CUMULATIVE' && (tab === 'BALANCE' || tab === 'TRIAL'))}
                </span>
                <span className="rounded-full border border-[var(--primary-border)] bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-extrabold text-[var(--primary-text)]">
                  {tab === 'INCOME'
                    ? 'Mutasi Periode'
                    : calcMode === 'PERIOD'
                      ? 'Khusus Periode Ini'
                      : 'Kumulatif s/d Akhir'}
                </span>
              </div>
              {['JOURNAL', 'LEDGER'].includes(tab) && (
                <button
                  type="button"
                  onClick={() => setSortOrder((prev) => (prev === 'DESC' ? 'ASC' : 'DESC'))}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--panel-border)] bg-white px-2.5 py-1 text-[11px] font-bold text-[var(--text-secondary)] transition hover:border-[var(--primary-border)] hover:text-[var(--primary-text)] cursor-pointer"
                  title="Ubah urutan tanggal kalender"
                >
                  <ArrowUpDown className="h-3 w-3" />
                  {sortOrder === 'DESC' ? 'Tanggal Terbaru ↓' : 'Tanggal Terlama ↑'}
                </button>
              )}
            </div>
          )}
          {tab === 'JOURNAL' && (
            <JournalTab
              data={data}
              showForm={showForm}
              setShowForm={setShowForm}
              editingEntryId={editingEntryId}
              onCancelEdit={cancelEdit}
              entryDate={entryDate}
              setEntryDate={setEntryDate}
              description={description}
              setDescription={setDescription}
              reference={reference}
              setReference={setReference}
              lines={lines}
              setLine={setLine}
              addLine={() => setLines((c) => [...c, emptyLine()])}
              removeLine={(i) => setLines((c) => (c.length > 2 ? c.filter((_, idx) => idx !== i) : c))}
              accounts={activeAccounts}
              totalDebit={totalDebit}
              totalCredit={totalCredit}
              balanced={balanced}
              saving={saving}
              onSubmit={() => void submitEntry()}
              readOnly={scopeAll}
              onStartEdit={startEditEntry}
              onDelete={(id) => void deleteEntry(id)}
              dateRange={dateRange}
              sortOrder={sortOrder}
            />
          )}
          {tab === 'LEDGER' && (
            <LedgerTab
              data={data}
              accounts={activeAccounts}
              ledgerCode={ledgerCode}
              setLedgerCode={setLedgerCode}
              dateRange={dateRange}
              calcMode={calcMode}
              sortOrder={sortOrder}
            />
          )}
          {tab === 'TRIAL' && <TrialTab trial={trial} calcMode={calcMode} />}
          {tab === 'INCOME' && <IncomeTab income={income} period={period} dateRange={dateRange} />}
          {tab === 'BALANCE' && <BalanceTab sheet={sheet} calcMode={calcMode} inventoryAsset={data?.inventoryAsset} />}
          {tab === 'COA' && (
            <CoaTab
              accounts={data.coa}
              seeding={seeding}
              onSyncDefaults={() => void handleSeed()}
              onSave={async (account) => {
                try {
                  await saveAccount(currentBranch.id, account);
                  onShowToast?.('Akun Disimpan', `Akun ${account.code} · ${account.name} tersimpan.`);
                  await refresh();
                  return true;
                } catch (err) {
                  onShowToast?.('Gagal', err instanceof Error ? err.message : 'Akun gagal disimpan.');
                  return false;
                }
              }}
              onDelete={async (accountId) => {
                try {
                  await deleteAccount(currentBranch.id, accountId);
                  onShowToast?.('Akun Dihapus', 'Akun berhasil dihapus.');
                  await refresh();
                } catch (err) {
                  onShowToast?.('Gagal', err instanceof Error ? err.message : 'Akun gagal dihapus.');
                }
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

// ── Jurnal Umum ────────────────────────────────────────────────────────────────

function JournalTab(props: {
  data: AccountingData;
  showForm: boolean; setShowForm: (v: boolean) => void;
  editingEntryId: string | null; onCancelEdit: () => void;
  entryDate: string; setEntryDate: (v: string) => void;
  description: string; setDescription: (v: string) => void;
  reference: string; setReference: (v: string) => void;
  lines: DraftLine[]; setLine: (i: number, patch: Partial<DraftLine>) => void;
  addLine: () => void; removeLine: (i: number) => void;
  accounts: Account[];
  totalDebit: number; totalCredit: number; balanced: boolean;
  saving: boolean; onSubmit: () => void; readOnly?: boolean;
  onStartEdit: (entry: JournalEntry) => void; onDelete: (id: string) => void;
  dateRange?: BalanceRange;
  sortOrder?: 'DESC' | 'ASC';
}) {
  const { data, accounts, sortOrder = 'DESC' } = props;
  const isEditing = props.editingEntryId != null;
  const accountName = (code: string) => accounts.find((a) => a.code === code)?.name || code;
  const visibleEntries = useMemo(() => {
    const filtered = props.dateRange
      ? data.entries.filter((entry) => entry.entryDate >= props.dateRange!.from && entry.entryDate <= props.dateRange!.to)
      : data.entries;
    return [...filtered].sort((a, b) => {
      const cmp = a.entryDate.localeCompare(b.entryDate) || a.createdAt.localeCompare(b.createdAt);
      return sortOrder === 'ASC' ? cmp : -cmp;
    });
  }, [data.entries, props.dateRange, sortOrder]);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-[var(--text-primary)]">Ayat Jurnal Periode Ini <span className="text-[var(--text-tertiary)]">({visibleEntries.length})</span></h3>
        {props.readOnly ? (
          <span className="rounded-xl bg-[var(--surface-secondary)] px-3 py-1.5 text-[11px] font-bold text-[var(--text-tertiary)]">Mode konsolidasi — baca saja</span>
        ) : (
        <button
          type="button"
          onClick={() => (props.showForm ? props.onCancelEdit() : props.setShowForm(true))}
          className="ui-button ui-button-primary min-h-9 px-3.5 text-[12px]"
        >
          <Plus className="h-4 w-4" /> {props.showForm ? 'Tutup Form' : 'Buat Jurnal'}
        </button>
        )}
      </div>

      {props.showForm && (
        <div className="ui-card p-5 space-y-4">
          <p className="text-[11px] font-black uppercase tracking-wider text-[var(--primary-hover)]">{isEditing ? 'Edit Ayat Jurnal' : 'Ayat Jurnal Baru'}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Tanggal</label>
              <input type="date" value={props.entryDate} onChange={(e) => props.setEntryDate(e.target.value)} className="ui-input w-full font-mono" />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Keterangan</label>
              <input type="text" value={props.description} onChange={(e) => props.setDescription(e.target.value)} placeholder="mis. Bayar sewa outlet Agustus" className="ui-input w-full" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="hidden grid-cols-12 gap-2 px-1 text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)] sm:grid">
              <span className="col-span-5">Akun</span>
              <span className="col-span-3 text-right">Debit</span>
              <span className="col-span-3 text-right">Kredit</span>
              <span className="col-span-1" />
            </div>
            {props.lines.map((line, i) => (
              <div key={i} className="grid grid-cols-12 items-center gap-2">
                <select
                  value={line.code}
                  onChange={(e) => props.setLine(i, { code: e.target.value })}
                  className="ui-input col-span-12 sm:col-span-5 text-[12px]"
                >
                  <option value="">— pilih akun —</option>
                  {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
                </select>
                <input
                  type="number" min={0} inputMode="numeric"
                  value={line.debit || ''}
                  onChange={(e) => props.setLine(i, { debit: Number(e.target.value) || 0, credit: 0 })}
                  placeholder="0"
                  className="ui-input col-span-5 sm:col-span-3 text-right font-mono text-[12px]"
                />
                <input
                  type="number" min={0} inputMode="numeric"
                  value={line.credit || ''}
                  onChange={(e) => props.setLine(i, { credit: Number(e.target.value) || 0, debit: 0 })}
                  placeholder="0"
                  className="ui-input col-span-5 sm:col-span-3 text-right font-mono text-[12px]"
                />
                <button type="button" onClick={() => props.removeLine(i)} className="col-span-2 sm:col-span-1 flex justify-center text-[var(--text-tertiary)] hover:text-[var(--accent-red)]" title="Hapus baris">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button type="button" onClick={props.addLine} className="text-[12px] font-bold text-[var(--primary-hover)] hover:underline">+ Tambah baris</button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--panel-border-light)] pt-3">
            <div className="flex items-center gap-4 text-[12px] font-bold">
              <span className="text-[var(--text-secondary)]">Total Debit: <span className="font-mono text-[var(--text-primary)]">{rp(props.totalDebit)}</span></span>
              <span className="text-[var(--text-secondary)]">Total Kredit: <span className="font-mono text-[var(--text-primary)]">{rp(props.totalCredit)}</span></span>
              {props.balanced
                ? <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary-soft)] px-2 py-1 text-[11px] text-[var(--primary-text)]"><CheckCircle2 className="h-3.5 w-3.5" /> Seimbang</span>
                : <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--danger-soft)] px-2 py-1 text-[11px] text-[var(--accent-red)]"><AlertTriangle className="h-3.5 w-3.5" /> Selisih {rp(Math.abs(props.totalDebit - props.totalCredit))}</span>}
            </div>
            <div className="flex items-center gap-2">
              {isEditing && <button type="button" onClick={props.onCancelEdit} className="ui-button ui-button-secondary min-h-9 px-3">Batal</button>}
              <button type="button" disabled={!props.balanced || props.saving} onClick={props.onSubmit} className="ui-button ui-button-primary min-h-9 px-4">
                {props.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} {isEditing ? 'Simpan Perubahan' : 'Simpan Jurnal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {visibleEntries.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface-secondary)] p-10 text-center text-xs font-bold text-[var(--text-tertiary)]">Belum ada jurnal pada periode ini.</p>
      ) : (
        <div className="space-y-3">
          {visibleEntries.map((entry) => {
            const total = entry.lines.reduce((s, l) => s + l.debit, 0);
            const isVoid = entry.status === 'VOID';
            return (
              <div key={entry.id} className={`ui-card p-4 ${isVoid ? 'opacity-55' : ''}`}>
                <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[13px] font-bold text-[var(--text-primary)]">
                      {new Date(entry.entryDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                      {entry.reference && <span className="ml-2 rounded bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-secondary)]">{entry.reference}</span>}
                      {isVoid && <span className="ml-2 rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent-red)]">VOID</span>}
                    </p>
                    <p className="text-[12px] font-semibold text-[var(--text-secondary)]">{entry.description || '—'}
                      {entry.source !== 'MANUAL' && <span className="ml-1.5 text-[10px] font-bold uppercase text-[var(--text-tertiary)]">· {entry.source}</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="mr-1 font-mono text-[13px] font-bold text-[var(--text-primary)]">{rp(total)}</span>
                    {!props.readOnly && (<>
                    <button type="button" onClick={() => props.onStartEdit(entry)} className="rounded-lg p-1 text-[var(--text-tertiary)] hover:bg-[var(--brand-100)] hover:text-[var(--primary-hover)]" title="Edit jurnal">
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => { if (window.confirm(`Hapus permanen jurnal "${entry.description || entry.entryDate}" (${rp(total)})?`)) props.onDelete(entry.id); }}
                      className="rounded-lg p-1 text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--accent-red)]" title="Hapus jurnal">
                      <Trash2 className="h-4 w-4" />
                    </button>
                    </>)}
                  </div>
                </div>
                <div className="space-y-1">
                  {entry.lines.map((line) => (
                    <div key={line.id} className="grid grid-cols-12 gap-2 text-[12px]">
                      <span className={`col-span-6 ${line.credit > 0 ? 'pl-4' : ''} font-semibold text-[var(--text-primary)]`}>
                        {line.accountCode} · {accountName(line.accountCode)}
                        {line.memo && <span className="ml-1 text-[10px] font-normal text-[var(--text-tertiary)]">({line.memo})</span>}
                      </span>
                      <span className="col-span-3 text-right font-mono text-[var(--text-secondary)]">{line.debit > 0 ? rp(line.debit) : ''}</span>
                      <span className="col-span-3 text-right font-mono text-[var(--text-secondary)]">{line.credit > 0 ? rp(line.credit) : ''}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Buku Besar ─────────────────────────────────────────────────────────────────

function LedgerTab({ data, accounts, ledgerCode, setLedgerCode, dateRange, calcMode = 'PERIOD', sortOrder = 'ASC' }: {
  data: AccountingData; accounts: Account[]; ledgerCode: string; setLedgerCode: (v: string) => void;
  dateRange?: BalanceRange;
  calcMode?: BalanceCalcMode;
  sortOrder?: 'DESC' | 'ASC';
}) {
  const account = accounts.find((a) => a.code === ledgerCode);
  const opening = data.openingBalances.find((o) => o.accountCode === ledgerCode);
  const sign = account?.normalBalance === 'CREDIT' ? -1 : 1;
  const openingNet = calcMode === 'CUMULATIVE' && opening ? sign * (opening.debit - opening.credit) : 0;

  // Saldo berjalan selalu dihitung kronologis (terlama -> terbaru), baru setelah itu
  // urutan tampilannya dapat dibalik bila pengguna memilih sort "Tanggal Terbaru".
  const { rows, displayRows, rangeOpeningNet } = useMemo(() => {
    if (!account) {
      return {
        rows: [] as Array<{ date: string; description: string; debit: number; credit: number; running: number }>,
        displayRows: [] as Array<{ date: string; description: string; debit: number; credit: number; running: number }>,
        rangeOpeningNet: openingNet,
      };
    }
    let before = 0;
    const inRange: Array<{ date: string; description: string; debit: number; credit: number }> = [];
    data.entries.filter((e) => e.status !== 'VOID').forEach((entry) => {
      entry.lines.filter((l) => l.accountCode === ledgerCode).forEach((line) => {
        if (dateRange && entry.entryDate < dateRange.from) {
          if (calcMode === 'CUMULATIVE') before += sign * (line.debit - line.credit);
          return;
        }
        if (dateRange && entry.entryDate > dateRange.to) return;
        inRange.push({ date: entry.entryDate, description: entry.description, debit: line.debit, credit: line.credit });
      });
    });
    inRange.sort((x, y) => x.date.localeCompare(y.date));
    const start = openingNet + before;
    let running = start;
    const chronological = inRange.map((r) => {
      running += sign * (r.debit - r.credit);
      return { ...r, running };
    });
    return {
      rows: chronological,
      displayRows: sortOrder === 'DESC' ? [...chronological].reverse() : chronological,
      rangeOpeningNet: start,
    };
  }, [account, data.entries, ledgerCode, openingNet, sign, dateRange, calcMode, sortOrder]);

  // Total mutasi pada rentang yang sedang ditampilkan saja -- tidak ikut membawa
  // mutasi tanggal lain. Saldo akhir diambil dari baris terakhir agar konsisten
  // dengan kolom saldo berjalan.
  const totals = useMemo(() => ({
    debit: rows.reduce((sum, r) => sum + r.debit, 0),
    credit: rows.reduce((sum, r) => sum + r.credit, 0),
    ending: rows.length > 0 ? rows[rows.length - 1].running : rangeOpeningNet,
  }), [rows, rangeOpeningNet]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Akun</label>
        <select value={ledgerCode} onChange={(e) => setLedgerCode(e.target.value)} className="ui-input max-w-md">
          <option value="">— pilih akun untuk lihat buku besar —</option>
          {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
        </select>
      </div>

      {!account ? (
        <p className="rounded-2xl bg-[var(--surface-secondary)] p-10 text-center text-xs font-bold text-[var(--text-tertiary)]">Pilih akun untuk menampilkan mutasi & saldo berjalan.</p>
      ) : (
        <div className="ui-card overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--panel-border)] p-4">
            <div>
              <p className="text-sm font-bold text-[var(--text-primary)]">{account.code} · {account.name}</p>
              <p className="text-[11px] font-semibold text-[var(--text-tertiary)]">{TYPE_LABEL[account.type]} · Saldo normal {account.normalBalance === 'DEBIT' ? 'Debit' : 'Kredit'}</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]" style={{ fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr className="border-b border-[var(--panel-border-light)] text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">
                  <th className="p-3 text-left">Tanggal</th>
                  <th className="p-3 text-left">Keterangan</th>
                  <th className="p-3 text-right">Debit</th>
                  <th className="p-3 text-right">Kredit</th>
                  <th className="p-3 text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-[var(--panel-border-light)] bg-[var(--surface-secondary)]/50">
                  {/* Saldo tepat SEBELUM rentang yang dipilih, bukan saldo awal bulan.
                      Labelnya ikut berubah supaya tidak menyesatkan saat rentangnya
                      dipersempit ke satu hari. */}
                  <td className="p-3 font-semibold text-[var(--text-tertiary)]" colSpan={4}>
                    {calcMode === 'PERIOD' ? 'Saldo awal (khusus periode terpilih)' : dateRange ? 'Saldo sebelum rentang ini' : 'Saldo awal periode'}
                  </td>
                  <td className="p-3 text-right font-mono font-bold text-[var(--text-primary)]">{rp(rangeOpeningNet)}</td>
                </tr>
                {displayRows.map((r, i) => (
                  <tr key={i} className="border-b border-[var(--panel-border-light)] last:border-0">
                    <td className="p-3 font-mono text-[var(--text-secondary)]">{new Date(r.date).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                    <td className="p-3 text-[var(--text-primary)]">{r.description || '—'}</td>
                    <td className="p-3 text-right font-mono text-[var(--text-secondary)]">{r.debit > 0 ? rp(r.debit) : ''}</td>
                    <td className="p-3 text-right font-mono text-[var(--text-secondary)]">{r.credit > 0 ? rp(r.credit) : ''}</td>
                    <td className="p-3 text-right font-mono font-bold text-[var(--text-primary)]">{rp(r.running)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={5} className="p-6 text-center text-[var(--text-tertiary)]">Tidak ada mutasi pada periode ini.</td></tr>
                )}
                <tr className="border-t-2 border-[var(--panel-border-strong)] bg-[var(--surface-secondary)]/60">
                  <td className="p-3 text-[11px] font-black uppercase tracking-wider text-[var(--text-secondary)]" colSpan={2}>Total Mutasi</td>
                  <td className="p-3 text-right font-mono font-black text-[var(--text-primary)]">{rp(totals.debit)}</td>
                  <td className="p-3 text-right font-mono font-black text-[var(--text-primary)]">{rp(totals.credit)}</td>
                  <td className="p-3 text-right font-mono font-black text-[var(--text-primary)]">{rp(totals.ending)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Neraca Saldo ───────────────────────────────────────────────────────────────

function TrialTab({ trial, calcMode = 'PERIOD' }: { trial: ReturnType<typeof buildTrialBalance>; calcMode?: BalanceCalcMode }) {
  return (
    <div className="ui-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-[var(--panel-border)] p-4">
        <div>
          <h3 className="text-sm font-bold text-[var(--text-primary)]">
            {calcMode === 'PERIOD' ? 'Neraca Saldo (Khusus Mutasi Periode Ini)' : 'Neraca Saldo (Kumulatif s/d Akhir Periode)'}
          </h3>
          <p className="mt-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">
            {calcMode === 'PERIOD'
              ? 'Hanya menghitung transaksi di dalam bulan/rentang tanggal yang dipilih.'
              : 'Menggabungkan saldo awal bulan-bulan sebelumnya ditambah mutasi sampai tanggal akhir.'}
          </p>
        </div>
        {trial.isBalanced
          ? <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary-soft)] px-2 py-1 text-[11px] font-bold text-[var(--primary-text)]"><CheckCircle2 className="h-3.5 w-3.5" /> Seimbang</span>
          : <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--danger-soft)] px-2 py-1 text-[11px] font-bold text-[var(--accent-red)]"><AlertTriangle className="h-3.5 w-3.5" /> Tidak seimbang</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr className="border-b border-[var(--panel-border-light)] text-[10px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">
              <th className="p-3 text-left">Kode</th>
              <th className="p-3 text-left">Nama Akun</th>
              <th className="p-3 text-right">Debit</th>
              <th className="p-3 text-right">Kredit</th>
            </tr>
          </thead>
          <tbody>
            {trial.rows.map((row) => (
              <tr key={row.account.code} className="border-b border-[var(--panel-border-light)] last:border-0">
                <td className="p-3 font-mono text-[var(--text-secondary)]">{row.account.code}</td>
                <td className="p-3 font-semibold text-[var(--text-primary)]">{row.account.name}</td>
                <td className="p-3 text-right font-mono text-[var(--text-primary)]">{row.debit > 0 ? rp(row.debit) : ''}</td>
                <td className="p-3 text-right font-mono text-[var(--text-primary)]">{row.credit > 0 ? rp(row.credit) : ''}</td>
              </tr>
            ))}
            {trial.rows.length === 0 && <tr><td colSpan={4} className="p-6 text-center text-[var(--text-tertiary)]">Belum ada saldo.</td></tr>}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-[var(--panel-border-strong)] font-bold">
              <td className="p-3" colSpan={2}>TOTAL</td>
              <td className="p-3 text-right font-mono text-[var(--text-primary)]">{rp(trial.totalDebit)}</td>
              <td className="p-3 text-right font-mono text-[var(--text-primary)]">{rp(trial.totalCredit)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// ── Laba Rugi ──────────────────────────────────────────────────────────────────

function IncomeTab({ income, period, dateRange }: {
  income: ReturnType<typeof buildIncomeStatement>;
  period: string;
  dateRange?: BalanceRange;
}) {
  const Section = ({ title, rows }: { title: string; rows: typeof income.revenues }) => (
    <div>
      <p className="mb-1 text-[11px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">{title}</p>
      {rows.length === 0 ? <p className="py-2 text-[12px] text-[var(--text-tertiary)]">—</p> : rows.map((r) => (
        <div key={r.account.code} className="flex justify-between py-1 text-[13px]">
          <span className="text-[var(--text-primary)]">{r.account.name}</span>
          <span className="font-mono font-semibold text-[var(--text-primary)]">{rp(r.periodNet)}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div className="ui-card mx-auto max-w-2xl p-6" style={{ fontVariantNumeric: 'tabular-nums' }}>
      <h3 className="text-center text-sm font-black uppercase tracking-wide text-[var(--text-primary)]">Laporan Laba Rugi</h3>
      <p className="mb-5 text-center text-[11px] font-semibold text-[var(--text-tertiary)]">
        {/* Ikut rentang aktif; tanpa ini judul tetap menyebut satu bulan penuh
            padahal angkanya sudah dipersempit ke hari atau minggu. */}
        Periode {dateRange ? dateLabel(dateRange) : new Date(period + '-01').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}
      </p>
      <div className="space-y-4">
        <Section title="Pendapatan" rows={income.revenues} />
        <div className="flex justify-between border-t border-[var(--panel-border-light)] py-2 text-[13px] font-bold">
          <span>Total Pendapatan</span><span className="font-mono text-[var(--primary-hover)]">{rp(income.totalRevenue)}</span>
        </div>
        <Section title="Beban" rows={income.expenses} />
        <div className="flex justify-between border-t border-[var(--panel-border-light)] py-2 text-[13px] font-bold">
          <span>Total Beban</span><span className="font-mono text-[var(--accent-red)]">({rp(income.totalExpense)})</span>
        </div>
        <div className={`flex justify-between rounded-xl px-4 py-3 text-sm font-black ${income.netIncome >= 0 ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'bg-[var(--danger-soft)] text-[var(--accent-red)]'}`}>
          <span>{income.netIncome >= 0 ? 'LABA BERSIH' : 'RUGI BERSIH'}</span>
          <span className="font-mono">{rp(income.netIncome)}</span>
        </div>
      </div>
    </div>
  );
}

// ── Neraca ─────────────────────────────────────────────────────────────────────

function BalanceTab({ sheet, calcMode = 'PERIOD', inventoryAsset }: {
  sheet: ReturnType<typeof buildBalanceSheet>;
  calcMode?: BalanceCalcMode;
  // Nilai stok dapur, disajikan sebagai informasi DI LUAR total neraca.
  inventoryAsset?: number;
}) {
  const Row = ({ label, value, indent }: { label: string; value: number; indent?: boolean }) => (
    <div className={`flex justify-between py-1 text-[13px] ${indent ? 'pl-2' : ''}`}>
      <span className="text-[var(--text-primary)]">{label}</span>
      <span className="font-mono font-semibold text-[var(--text-primary)]">{rp(value)}</span>
    </div>
  );
  const val = (b: typeof sheet.assets[number]) => (calcMode === 'PERIOD' ? b.periodNet : b.asOfNet);
  return (
    <div className="ui-card mx-auto max-w-3xl p-6" style={{ fontVariantNumeric: 'tabular-nums' }}>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-black uppercase tracking-wide text-[var(--text-primary)]">
            {calcMode === 'PERIOD' ? 'Neraca (Perubahan Khusus Periode Ini)' : 'Neraca (Posisi Kumulatif)'}
          </h3>
          <p className="mt-0.5 text-[11px] font-medium text-[var(--text-tertiary)]">
            {calcMode === 'PERIOD'
              ? 'Menampilkan perubahan bersih aset, kewajiban, modal, dan laba/rugi khusus pada rentang terpilih.'
              : 'Menampilkan posisi saldo kumulatif aset, kewajiban, dan modal s/d akhir periode.'}
          </p>
        </div>
        {sheet.isBalanced
          ? <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary-soft)] px-2 py-1 text-[11px] font-bold text-[var(--primary-text)]"><CheckCircle2 className="h-3.5 w-3.5" /> Seimbang</span>
          : <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--danger-soft)] px-2 py-1 text-[11px] font-bold text-[var(--accent-red)]"><AlertTriangle className="h-3.5 w-3.5" /> Selisih {rp(Math.abs(sheet.totalAssets - (sheet.totalLiabilities + sheet.totalEquity)))}</span>}
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <p className="mb-1 text-[11px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Aset</p>
          {sheet.assets.map((a) => <Row key={a.account.code} label={a.account.name} value={val(a)} indent />)}
          <div className="mt-2 flex justify-between border-t-2 border-[var(--panel-border-strong)] pt-2 text-[13px] font-black">
            <span>TOTAL ASET</span><span className="font-mono">{rp(sheet.totalAssets)}</span>
          </div>
          {typeof inventoryAsset === 'number' && inventoryAsset > 0 && (
            /* DI LUAR total neraca. Nilai ini berasal dari stok dapur, bukan dari
               jurnal, jadi menjumlahkannya ke total aset akan membuat neraca tidak
               seimbang -- tidak ada sisi kredit yang mengimbanginya. */
            <div className="mt-3 rounded-xl bg-[var(--surface-secondary)] px-3 py-2">
              <div className="flex justify-between text-[12px] font-bold">
                <span style={{ color: 'var(--text-secondary)' }}>Nilai Stok Dapur</span>
                <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>{rp(inventoryAsset)}</span>
              </div>
              <p className="mt-1 text-[10px] leading-relaxed" style={{ color: 'var(--text-tertiary)' }}>
                Informasi dari stok nyata, di luar buku besar. Belum dijurnal sebagai aset
                karena pembeliannya sudah tercatat sebagai beban.
              </p>
            </div>
          )}
        </div>
        <div>
          <p className="mb-1 text-[11px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Kewajiban</p>
          {sheet.liabilities.length === 0 ? <p className="py-1 text-[12px] text-[var(--text-tertiary)]">—</p> : sheet.liabilities.map((a) => <Row key={a.account.code} label={a.account.name} value={val(a)} indent />)}
          <div className="mt-1 flex justify-between border-t border-[var(--panel-border-light)] py-1 text-[13px] font-bold">
            <span>Total Kewajiban</span><span className="font-mono">{rp(sheet.totalLiabilities)}</span>
          </div>
          <p className="mb-1 mt-4 text-[11px] font-black uppercase tracking-wider text-[var(--text-tertiary)]">Modal</p>
          {sheet.equity.map((a) => <Row key={a.account.code} label={a.account.name} value={val(a)} indent />)}
          <Row label={calcMode === 'PERIOD' ? 'Laba (Rugi) Periode Ini' : 'Laba (Rugi) Berjalan'} value={sheet.cumulativeNetIncome} indent />
          <div className="mt-1 flex justify-between border-t border-[var(--panel-border-light)] py-1 text-[13px] font-bold">
            <span>Total Modal</span><span className="font-mono">{rp(sheet.totalEquity)}</span>
          </div>
          <div className="mt-2 flex justify-between border-t-2 border-[var(--panel-border-strong)] pt-2 text-[13px] font-black">
            <span>TOTAL KEWAJIBAN + MODAL</span><span className="font-mono">{rp(sheet.totalLiabilities + sheet.totalEquity)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Rekomendasi Posting ────────────────────────────────────────────────────────

// Label periode yang sedang ditampilkan. Neraca dan Neraca Saldo memakai kata
// 'per' karena keduanya melaporkan saldo PADA satu tanggal, sedangkan jurnal,
// buku besar, dan laba rugi melaporkan rentang. Membedakannya penting supaya
// pembaca tidak mengira neraca hanya memuat transaksi rentang itu saja.
const dateLabel = (range?: { from: string; to: string }, asOf = false) => {
  const fmt = (key: string) => new Date(`${key}T00:00:00`).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  if (!range) return asOf ? 'Akhir periode' : 'Seluruh periode';
  if (asOf) return `Per ${fmt(range.to)}`;
  return range.from === range.to ? fmt(range.from) : `${fmt(range.from)} — ${fmt(range.to)}`;
};

const REC_KIND: Record<JournalRecommendation['kind'], { label: string; tone: string }> = {
  SALES: { label: 'Penjualan', tone: 'bg-emerald-100 text-emerald-700' },
  MERCHANT_SALES: { label: 'Merchant Online', tone: 'bg-emerald-100 text-emerald-800' },
  EXPENSE: { label: 'Beban', tone: 'bg-rose-100 text-rose-700' },
  INCOME: { label: 'Pemasukan', tone: 'bg-sky-100 text-sky-700' },
  PAYROLL: { label: 'Gaji', tone: 'bg-violet-100 text-violet-700' },
  STAFF_MEAL: { label: 'Makan Staff', tone: 'bg-amber-100 text-amber-700' },
  INVENTORY: { label: 'Persediaan', tone: 'bg-teal-100 text-teal-700' },
};

const MERCHANT_BADGE: Record<'GRABFOOD' | 'SHOPEEFOOD' | 'GOFOOD', { label: string; tone: string }> = {
  GRABFOOD: { label: 'GrabFood', tone: 'bg-emerald-100 text-emerald-800 border border-emerald-200' },
  SHOPEEFOOD: { label: 'ShopeeFood', tone: 'bg-orange-100 text-orange-800 border border-orange-200' },
  GOFOOD: { label: 'GoFood (Gojek)', tone: 'bg-teal-100 text-teal-800 border border-teal-200' },
};

function RecommendTab({ recs, loading, accounts, postingId, diagnostics, dismissedCount, otherDismissedCount, onReload, onConfirm, onDismiss, onRestoreAll }: {
  recs: JournalRecommendation[];
  loading: boolean;
  accounts: Account[];
  postingId: string | null;
  diagnostics: RecommendationDiagnostics | null;
  dismissedCount: number;
  otherDismissedCount: number;
  onReload: () => void;
  onConfirm: (rec: JournalRecommendation, override: { lines: Array<{ code: string; debit: number; credit: number }>; entryDate: string; description: string }) => void;
  // Membawa rekomendasi utuh, bukan id: cuplikan judul & nilainya ikut disimpan
  // ke riwayat agar tetap terbaca walau tidak dihasilkan ulang nanti.
  onDismiss: (rec: JournalRecommendation) => void;
  onRestoreAll: () => void;
}) {
  const [editId, setEditId] = useState<string | null>(null);
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [draftDate, setDraftDate] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  // State bantu koreksi cepat khusus rekomendasi Merchant Online (Grab, Shopee, Gojek).
  const [merchantGrossEdit, setMerchantGrossEdit] = useState<number>(0);
  const [merchantNetEdit, setMerchantNetEdit] = useState<number>(0);
  const [merchantNetTouched, setMerchantNetTouched] = useState<boolean>(false);
  const [merchantFeeAccount, setMerchantFeeAccount] = useState<string>('');
  const nameOf = (code: string) => accounts.find((a) => a.code === code)?.name || code;

  const defaultFeeAccountCode = useMemo(() => (
    accounts.find((a) => a.code === '6-8100')?.code
      || accounts.find((a) => a.code === '6-8000')?.code
      || accounts.find((a) => a.code === '6-6000')?.code
      || accounts.find((a) => a.type === 'EXPENSE')?.code
      || ''
  ), [accounts]);
  const bankAccountCode = useMemo(() => (
    accounts.find((a) => a.code === '1-1100')?.code
      || accounts.find((a) => a.type === 'ASSET')?.code
      || '1-1100'
  ), [accounts]);
  const revenueAccountCode = useMemo(() => (
    accounts.find((a) => a.code === '4-1000')?.code
      || accounts.find((a) => a.type === 'REVENUE')?.code
      || '4-1000'
  ), [accounts]);

  const syncMerchantDraftLines = (gross: number, net: number, feeCode: string) => {
    const cleanGross = Math.max(0, Math.round(gross));
    const cleanNet = Math.max(0, Math.min(cleanGross, Math.round(net)));
    const feeAmount = Math.max(0, cleanGross - cleanNet);
    const nextLines: DraftLine[] = [];
    if (cleanNet > 0) {
      nextLines.push({ code: bankAccountCode, debit: cleanNet, credit: 0, memo: 'Pencairan bersih merchant' });
    }
    if (feeAmount > 0 && feeCode) {
      nextLines.push({ code: feeCode, debit: feeAmount, credit: 0, memo: 'Potongan / komisi merchant' });
    }
    if (cleanGross > 0) {
      nextLines.push({ code: revenueAccountCode, debit: 0, credit: cleanGross, memo: 'Penghasilan kotor merchant' });
    }
    setDraftLines(nextLines.length >= 2 ? nextLines : [emptyLine(), emptyLine()]);
  };

  const startEdit = (rec: JournalRecommendation) => {
    setEditId(rec.id);
    setDraftLines(rec.lines.map((l) => ({ code: l.code, debit: l.debit, credit: l.credit, memo: '' })));
    setDraftDate(rec.date);
    setDraftDesc(rec.title);
    if (rec.kind === 'MERCHANT_SALES') {
      setMerchantGrossEdit(rec.amount);
      setMerchantNetEdit(rec.amount);
      setMerchantNetTouched(false);
      setMerchantFeeAccount(defaultFeeAccountCode);
    }
  };
  const setDraftLine = (i: number, patch: Partial<DraftLine>) => setDraftLines((c) => c.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const editDebit = draftLines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const editCredit = draftLines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const editBalanced = Math.round(editDebit * 100) === Math.round(editCredit * 100) && editDebit > 0;

  if (loading) {
    return <div className="flex items-center justify-center gap-2 py-16 text-sm font-bold text-[var(--text-tertiary)]"><Loader2 className="h-5 w-5 animate-spin" /> Menyusun rekomendasi…</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--text-primary)]">Rekomendasi Jurnal Otomatis <span className="text-[var(--text-tertiary)]">({recs.length})</span></h3>
          <p className="text-[12px] font-semibold text-[var(--text-secondary)]">Transaksi yang belum dijurnal — tinjau, sesuaikan bila perlu, lalu konfirmasi untuk posting.</p>
        </div>
        <button type="button" onClick={onReload} className="ui-button ui-button-secondary min-h-9 px-3 text-[12px]"><RotateCcw className="h-4 w-4" /> Segarkan</button>
      </div>

      {diagnostics?.perBranch?.length ? (
        <div className="rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)]/60 px-3 py-2">
          <p className="text-[10px] font-black uppercase tracking-wide text-[var(--text-tertiary)]">Rincian per cabang</p>
          <div className="mt-1 space-y-0.5">
            {(diagnostics.perBranch || []).map((branch) => (
              <p key={branch.branchId} className="text-[10px] font-semibold text-[var(--text-secondary)]">
                <span className="font-black">{branch.branchName || branch.branchId}</span>
                {' · '}{branch.paidOrders || 0} order PAID
                {' · '}offline: {branch.offlineSalesRecommendations || 0} aktif / {branch.offlineSalesJournaled || 0} dijurnal / {branch.offlineSalesDismissed || 0} diabaikan
                {' · '}merchant: {branch.merchantSalesRecommendations || 0} aktif / {branch.merchantSalesJournaled || 0} dijurnal / {branch.merchantSalesDismissed || 0} diabaikan
                {branch.coaAccounts === 0 && <span className="font-black text-rose-600"> · COA belum disiapkan</span>}
              </p>
            ))}
          </div>
        </div>
      ) : null}

      {recs.length === 0 ? (
        <div className="rounded-2xl border border-[var(--panel-border)] bg-[var(--surface-card)] p-10 text-center">
          {dismissedCount > 0 ? (
            <>
              <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-amber-500" />
              <p className="text-sm font-bold text-[var(--text-primary)]">
                {dismissedCount} rekomendasi sedang diabaikan
              </p>
              <p className="mx-auto mt-1 max-w-md text-[12px] font-semibold text-[var(--text-tertiary)]">
                Rekomendasi yang pernah diabaikan tidak dihitung ulang. Pulihkan riwayat pengabaian untuk
                memunculkannya lagi selama transaksi sumbernya belum dijurnal.
              </p>
              <button type="button" onClick={onRestoreAll} className="ui-button ui-button-secondary mx-auto mt-4 min-h-9 px-4 text-[12px]">
                <RotateCcw className="h-4 w-4" /> Pulihkan {dismissedCount} rekomendasi periode ini
              </button>
              {otherDismissedCount > 0 && (
                <p className="mt-2 text-[10px] font-semibold text-[var(--text-tertiary)]">
                  {otherDismissedCount} pengabaian lain (periode lama/arsip) tidak ikut dipulihkan; kelola per item di Riwayat Diabaikan.
                </p>
              )}
            </>
          ) : otherDismissedCount > 0 ? (
            <>
              <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-amber-500" />
              <p className="text-sm font-bold text-[var(--text-primary)]">Tidak ada rekomendasi baru pada periode ini</p>
              <p className="mx-auto mt-1 max-w-md text-[12px] font-semibold text-[var(--text-tertiary)]">
                {otherDismissedCount} pengabaian dari periode lain atau yang diarsipkan tetap menahan rekomendasinya.
                Buka Riwayat Diabaikan untuk memilih mana yang perlu dipulihkan per item.
              </p>
            </>
          ) : (
            <>
              <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-[var(--primary-hover)]" />
              <p className="text-sm font-bold text-[var(--text-primary)]">
                {(diagnostics?.paidOrders || 0) + (diagnostics?.expenses || 0) + (diagnostics?.payrollStaff || 0) === 0
                  ? 'Belum ada transaksi pada periode ini'
                  : 'Semua transaksi periode ini sudah dijurnal 🎉'}
              </p>
              <p className="mt-1 text-[12px] font-semibold text-[var(--text-tertiary)]">
                Rekomendasi baru muncul otomatis saat ada penjualan, biaya, atau gaji yang belum tercatat.
              </p>
            </>
          )}
          {diagnostics && (
            <p className="mt-3 text-[10px] font-semibold uppercase tracking-wide text-[var(--text-faint)]">
              {diagnostics.paidOrders || 0} order · {diagnostics.expenses || 0} biaya · {diagnostics.payrollStaff || 0} payroll
              {' · '}{diagnostics.postedSources || 0} sumber sudah dijurnal · {diagnostics.dismissedSources || 0} diabaikan
            </p>
          )}
        </div>
      ) : (
        recs.map((rec, index) => {
          const kind = REC_KIND[rec.kind] || REC_KIND.SALES;
          const merchantBadge = rec.merchantChannel ? MERCHANT_BADGE[rec.merchantChannel] : null;
          const isMerchantRec = rec.kind === 'MERCHANT_SALES';
          const isEditing = editId === rec.id;
          const isPosting = postingId === rec.id;
          const category = (rec.kind === 'SALES' || rec.kind === 'MERCHANT_SALES')
            ? 'INCOME'
            : (rec.kind === 'PAYROLL' || rec.kind === 'STAFF_MEAL')
              ? 'PAYROLL'
              : (rec.kind === 'EXPENSE' || rec.kind === 'INCOME')
                ? 'EXPENSE'
                : 'OTHER';
          const previousCategory = index > 0
            ? ((recs[index - 1].kind === 'SALES' || recs[index - 1].kind === 'MERCHANT_SALES')
              ? 'INCOME'
              : (recs[index - 1].kind === 'PAYROLL' || recs[index - 1].kind === 'STAFF_MEAL')
                ? 'PAYROLL'
                : (recs[index - 1].kind === 'EXPENSE' || recs[index - 1].kind === 'INCOME')
                  ? 'EXPENSE'
                  : 'OTHER')
            : null;
          const categoryLabel = category === 'INCOME'
            ? `Pendapatan (${recs.filter((item) => item.kind === 'SALES' || item.kind === 'MERCHANT_SALES').length})`
            : category === 'PAYROLL'
              ? `Payroll & staff (${recs.filter((item) => item.kind === 'PAYROLL' || item.kind === 'STAFF_MEAL').length})`
              : category === 'EXPENSE'
                ? `Beban & pemasukan (${recs.filter((item) => item.kind === 'EXPENSE' || item.kind === 'INCOME').length})`
                : `Lainnya (${recs.filter((item) => !['SALES', 'MERCHANT_SALES', 'PAYROLL', 'STAFF_MEAL', 'EXPENSE', 'INCOME'].includes(item.kind)).length})`;
          return (
            <React.Fragment key={rec.id}>
              {category !== previousCategory && (
                <p className="mt-1 text-[11px] font-black uppercase tracking-wider text-[var(--primary-hover)]">{categoryLabel}</p>
              )}
              <div className="ui-card p-4">
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase tracking-wider shrink-0 ${merchantBadge ? merchantBadge.tone : kind.tone}`}>
                    {merchantBadge ? `Merchant · ${merchantBadge.label}` : kind.label}
                  </span>
                          <div>
                            <p className="text-[13px] font-bold text-[var(--text-primary)]">
                              {rec.branchName && <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-black uppercase text-slate-600">{rec.branchName}</span>}
                              {rec.title}
                            </p>
                    <p className="text-[11px] font-semibold text-[var(--text-tertiary)]">
                      {new Date(`${rec.date}T00:00:00`).toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
                      {isMerchantRec && ' · Penghasilan kotor sementara dari POS (koreksi pencairan bila sudah rekap)'}
                    </p>
                  </div>
                </div>
                <span className="font-mono text-[15px] font-black text-[var(--text-primary)]">{rp(rec.amount)}</span>
              </div>

              {isEditing ? (
                <div className="space-y-3 rounded-xl border border-[var(--panel-border)] bg-[var(--surface-secondary)] p-3">
                  {isMerchantRec && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <p className="text-[11px] font-black uppercase tracking-wider text-emerald-800">
                          Koreksi Penghasilan Kotor &amp; Pencairan Merchant
                        </p>
                        <span className="text-[11px] font-bold text-emerald-700">
                          Potongan / Komisi: <span className="font-mono">{rp(Math.max(0, merchantGrossEdit - merchantNetEdit))}</span>
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <label className="block space-y-1">
                          <span className="block text-[10px] font-bold uppercase text-slate-600">Penghasilan Kotor Aktual (Rp)</span>
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            value={merchantGrossEdit || ''}
                            onChange={(e) => {
                              const nextGross = Math.max(0, Number(e.target.value) || 0);
                              const nextNet = merchantNetTouched ? Math.min(nextGross, merchantNetEdit) : nextGross;
                              setMerchantGrossEdit(nextGross);
                              setMerchantNetEdit(nextNet);
                              syncMerchantDraftLines(nextGross, nextNet, merchantFeeAccount);
                            }}
                            className="ui-input w-full font-mono text-[12px]"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="block text-[10px] font-bold uppercase text-slate-600">Dana Bersih Cair ke Bank (Rp)</span>
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            value={merchantNetEdit || ''}
                            onChange={(e) => {
                              const rawNet = Math.max(0, Number(e.target.value) || 0);
                              const nextGross = rawNet > merchantGrossEdit ? rawNet : merchantGrossEdit;
                              setMerchantNetTouched(true);
                              setMerchantGrossEdit(nextGross);
                              setMerchantNetEdit(rawNet);
                              syncMerchantDraftLines(nextGross, rawNet, merchantFeeAccount);
                            }}
                            className="ui-input w-full font-mono text-[12px]"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="block text-[10px] font-bold uppercase text-slate-600">Akun Komisi / Potongan</span>
                          <select
                            value={merchantFeeAccount}
                            onChange={(e) => {
                              setMerchantFeeAccount(e.target.value);
                              syncMerchantDraftLines(merchantGrossEdit, merchantNetEdit, e.target.value);
                            }}
                            className="ui-input w-full text-[12px]"
                          >
                            {accounts.filter((a) => a.type === 'EXPENSE').map((a) => (
                              <option key={a.code} value={a.code}>{a.code} · {a.name}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <p className="text-[10px] font-medium text-slate-600">
                        Mengisi Kotor Aktual &amp; Dana Bersih Cair otomatis menyeimbangkan baris Bank ({bankAccountCode}), Beban Komisi, dan Pendapatan Penjualan ({revenueAccountCode}).
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input type="date" value={draftDate} onChange={(e) => setDraftDate(e.target.value)} className="ui-input font-mono text-[12px]" />
                    <input type="text" value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} placeholder="Keterangan" className="ui-input text-[12px] sm:col-span-2" />
                  </div>
                  {draftLines.map((line, i) => (
                    <div key={i} className="grid grid-cols-12 items-center gap-2">
                      <select value={line.code} onChange={(e) => setDraftLine(i, { code: e.target.value })} className="ui-input col-span-12 sm:col-span-5 text-[12px]">
                        <option value="">— pilih akun —</option>
                        {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
                      </select>
                      <input type="number" min={0} value={line.debit || ''} onChange={(e) => setDraftLine(i, { debit: Number(e.target.value) || 0, credit: 0 })} placeholder="Debit" className="ui-input col-span-6 sm:col-span-3 text-right font-mono text-[12px]" />
                      <input type="number" min={0} value={line.credit || ''} onChange={(e) => setDraftLine(i, { credit: Number(e.target.value) || 0, debit: 0 })} placeholder="Kredit" className="ui-input col-span-6 sm:col-span-3 text-right font-mono text-[12px]" />
                      <button type="button" onClick={() => setDraftLines((c) => (c.length > 2 ? c.filter((_, idx) => idx !== i) : c))} className="col-span-12 sm:col-span-1 flex justify-center text-[var(--text-tertiary)] hover:text-[var(--accent-red)]"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  ))}
                  <div className="flex items-center justify-between">
                    <button type="button" onClick={() => setDraftLines((c) => [...c, emptyLine()])} className="text-[12px] font-bold text-[var(--primary-hover)] hover:underline">+ Tambah baris</button>
                    {editBalanced
                      ? <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--primary-soft)] px-2 py-1 text-[11px] text-[var(--primary-text)]"><CheckCircle2 className="h-3.5 w-3.5" /> Seimbang</span>
                      : <span className="inline-flex items-center gap-1 rounded-lg bg-[var(--danger-soft)] px-2 py-1 text-[11px] text-[var(--accent-red)]"><AlertTriangle className="h-3.5 w-3.5" /> Selisih {rp(Math.abs(editDebit - editCredit))}</span>}
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setEditId(null)} className="ui-button ui-button-secondary min-h-8 px-3 text-[12px]">Batal</button>
                    <button type="button" disabled={!editBalanced || isPosting} onClick={() => { onConfirm(rec, { lines: draftLines.map((l) => ({ code: l.code, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })), entryDate: draftDate, description: draftDesc }); setEditId(null); }} className="ui-button ui-button-primary min-h-8 px-3 text-[12px]">{isPosting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Simpan & Posting</button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-1 rounded-xl bg-[var(--surface-secondary)] p-3">
                    {rec.lines.map((line, i) => (
                      <div key={i} className="grid grid-cols-12 gap-2 text-[12px]">
                        <span className={`col-span-6 font-semibold text-[var(--text-primary)] ${line.credit > 0 ? 'pl-4' : ''}`}>{line.code} · {nameOf(line.code)}</span>
                        <span className="col-span-3 text-right font-mono text-[var(--text-secondary)]">{line.debit > 0 ? rp(line.debit) : ''}</span>
                        <span className="col-span-3 text-right font-mono text-[var(--text-secondary)]">{line.credit > 0 ? rp(line.credit) : ''}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <button type="button" onClick={() => onDismiss(rec)} className="ui-button ui-button-secondary min-h-8 px-3 text-[12px]"><X className="h-4 w-4" /> Abaikan</button>
                    <button type="button" onClick={() => startEdit(rec)} className="ui-button ui-button-secondary min-h-8 px-3 text-[12px]"><Pencil className="h-4 w-4" /> {isMerchantRec ? 'Koreksi Merchant' : 'Sesuaikan'}</button>
                    <button type="button" disabled={isPosting} onClick={() => onConfirm(rec, { lines: rec.lines, entryDate: rec.date, description: rec.title })} className="ui-button ui-button-primary min-h-8 px-3.5 text-[12px]">{isPosting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Konfirmasi & Posting</button>
                  </div>
                </>
              )}
              </div>
            </React.Fragment>
          );
        })
      )}
    </div>
  );
}

// ── Bagan Akun ─────────────────────────────────────────────────────────────────

// Prefix kode per tipe akun mengikuti bagan akun standar (5 khusus HPP).
const TYPE_PREFIX: Record<AccountType, string> = {
  ASSET: '1', LIABILITY: '2', EQUITY: '3', REVENUE: '4', EXPENSE: '6',
};

/** Usulkan kode akun berikutnya supaya pengguna cukup mengisi NAMA & TIPE. */
function suggestAccountCode(type: AccountType, accounts: Account[]): string {
  const prefix = TYPE_PREFIX[type];
  const used = accounts
    .map((a) => a.code)
    .filter((c) => c.startsWith(prefix + '-'))
    .map((c) => Number(c.split('-')[1]) || 0);
  const next = (used.length ? Math.max(...used) : 0) + 100;
  return prefix + '-' + String(Math.min(next, 9999)).padStart(4, '0');
}
function CoaTab({ accounts, seeding, onSyncDefaults, onSave, onDelete }: {
  accounts: Account[];
  seeding?: boolean;
  onSyncDefaults?: () => void;
  onSave: (account: { id?: string; code: string; name: string; type: AccountType }) => Promise<boolean>;
  onDelete: (accountId: string) => Promise<void>;
}) {
  const groups: Account['type'][] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];
  const [editing, setEditing] = useState<Account | 'NEW' | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('EXPENSE');
  const [saving, setSaving] = useState(false);
  const isSystem = editing !== 'NEW' && editing?.isSystem === true;

  const open = (acc: Account | 'NEW') => {
    setEditing(acc);
    if (acc === 'NEW') { setType('EXPENSE'); setName(''); setCode(suggestAccountCode('EXPENSE', accounts)); }
    else { setCode(acc.code); setName(acc.name); setType(acc.type); }
  };
  const save = async () => {
    if (!code.trim() || !name.trim()) return;
    setSaving(true);
    const ok = await onSave({ id: editing !== 'NEW' && editing ? editing.id : undefined, code: code.trim(), name: name.trim(), type });
    setSaving(false);
    if (ok) setEditing(null);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-[var(--text-primary)]">Bagan Akun <span className="text-[var(--text-tertiary)]">({accounts.length})</span></h3>
        <div className="flex items-center gap-2">
          {onSyncDefaults && (
            <button type="button" disabled={seeding} onClick={onSyncDefaults} className="ui-button ui-button-secondary min-h-9 px-3 text-[12px]" title="Tambahkan akun inti terbaru (mis. Beban Komisi & Potongan Merchant) tanpa mengubah akun yang sudah ada">
              {seeding ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Sinkron Akun Inti
            </button>
          )}
          <button type="button" onClick={() => open('NEW')} className="ui-button ui-button-primary min-h-9 px-3.5 text-[12px]"><Plus className="h-4 w-4" /> Tambah Akun</button>
        </div>
      </div>

      {editing && (
        <div className="ui-card p-5 space-y-3">
          <p className="text-[11px] font-black uppercase tracking-wider text-[var(--primary-hover)]">{editing === 'NEW' ? 'Akun Baru' : 'Edit Akun'}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Kode</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} disabled={isSystem} placeholder="otomatis" className="ui-input w-full font-mono text-[12px] disabled:opacity-60" />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Nama Akun</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. Beban Kebersihan" className="ui-input w-full text-[12px]" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase text-[var(--text-tertiary)]">Tipe</label>
              <select value={type} onChange={(e) => { const t = e.target.value as AccountType; setType(t); if (editing === 'NEW') setCode(suggestAccountCode(t, accounts)); }} disabled={isSystem} className="ui-input w-full text-[12px] disabled:opacity-60">
                {groups.map((g) => <option key={g} value={g}>{TYPE_LABEL[g]}</option>)}
              </select>
            </div>
          </div>
          <p className="text-[10px] leading-snug text-[var(--text-tertiary)]">
            Saldo normal otomatis: <b>{type === 'ASSET' || type === 'EXPENSE' ? 'Debit' : 'Kredit'}</b>.
            {isSystem && ' Akun inti: kode & tipe terkunci (dipakai posting otomatis), hanya nama yang bisa diubah.'}
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="ui-button ui-button-secondary">Batal</button>
            <button type="button" disabled={saving || !code.trim() || !name.trim()} onClick={() => void save()} className="ui-button ui-button-primary">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Simpan
            </button>
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.map((groupType) => {
          const rows = accounts.filter((a) => a.type === groupType).sort((a, b) => a.code.localeCompare(b.code));
          if (rows.length === 0) return null;
          return (
            <div key={groupType} className="ui-card p-4">
              <p className="mb-2 text-[11px] font-black uppercase tracking-wider text-[var(--primary-hover)]">{TYPE_LABEL[groupType]}</p>
              <div className="space-y-0.5">
                {rows.map((a) => (
                  <div key={a.code} className="flex items-center justify-between gap-2 rounded-lg px-1 py-1 text-[12px] hover:bg-[var(--surface-secondary)]">
                    <span className="min-w-0 truncate text-[var(--text-primary)]">
                      <span className="font-mono text-[var(--text-tertiary)]">{a.code}</span> · {a.name}
                      {a.isSystem && <span className="ml-1.5 rounded bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[9px] font-bold uppercase text-[var(--text-tertiary)]">inti</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <button type="button" onClick={() => open(a)} className="rounded p-1 text-[var(--text-tertiary)] hover:text-[var(--primary-hover)]" title="Edit akun"><Pencil className="h-3.5 w-3.5" /></button>
                      {!a.isSystem && (
                        <button type="button" onClick={() => { if (window.confirm(`Hapus akun ${a.code} · ${a.name}?`)) void onDelete(a.id); }} className="rounded p-1 text-[var(--text-tertiary)] hover:text-[var(--accent-red)]" title="Hapus akun"><Trash2 className="h-3.5 w-3.5" /></button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
