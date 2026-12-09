import { ensureRealtimeAuth, getSupabase, isSupabaseConfigured } from '../lib/supabase';
import type { RealtimeConnectionState } from './orderService';

export type OperationalTable =
  | 'restaurant_tables'
  | 'menu_items'
  | 'menu_item_ingredients'
  | 'raw_materials'
  | 'condiment_groups'
  | 'condiment_options'
  | 'branch_operational_config'
  | 'expense_income_records';

const KNOWN_OPERATIONAL_TABLES = new Set<OperationalTable>([
  'restaurant_tables',
  'menu_items',
  'menu_item_ingredients',
  'raw_materials',
  'condiment_groups',
  'condiment_options',
  'branch_operational_config',
  'expense_income_records',
]);

/**
 * Langganan kanal privat `branch:<branchId>:operations` (dipulihkan untuk VPS
 * self-hosted sesuai migration 202612080058_vps_realtime_restore.sql).
 *
 * Event beruntun dalam jendela 220ms digabung per nama tabel sehingga operasi
 * massal (mis. Aktifkan Semua Meja, simpan resep multi-bahan, atau pemotongan
 * beberapa bahan baku sekaligus saat pembayaran) hanya memicu SATU pembacaan
 * ulang per domain yang terdampak.
 */
export function subscribeBranchOperations(
  branchId: string,
  onChange: (tables: ReadonlySet<OperationalTable>) => void,
  onConnectionState?: (state: RealtimeConnectionState) => void,
): () => void {
  if (!branchId || !isSupabaseConfigured()) return () => undefined;

  const supabase = getSupabase();
  let disposed = false;
  let timer = 0;
  let pendingTables = new Set<OperationalTable>();
  let channel: ReturnType<typeof supabase.channel> | null = null;

  const flush = () => {
    if (disposed || pendingTables.size === 0) return;
    const batch = pendingTables;
    pendingTables = new Set<OperationalTable>();
    onChange(batch);
  };

  const notify = (message?: { payload?: { table?: string } }) => {
    const rawTable = message?.payload?.table as OperationalTable | undefined;
    if (rawTable && KNOWN_OPERATIONAL_TABLES.has(rawTable)) {
      pendingTables.add(rawTable);
    } else {
      // Fallback aman bila format payload berubah: segarkan meja & bahan baku.
      pendingTables.add('restaurant_tables');
      pendingTables.add('raw_materials');
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, 220);
  };

  onConnectionState?.('CONNECTING');

  void ensureRealtimeAuth()
    .then(() => {
      if (disposed) return;
      channel = supabase
        .channel(`branch:${branchId}:operations`, { config: { private: true } })
        .on('broadcast', { event: 'INSERT' }, notify)
        .on('broadcast', { event: 'UPDATE' }, notify)
        .on('broadcast', { event: 'DELETE' }, notify)
        .subscribe((status) => {
          if (disposed) return;
          if (status === 'SUBSCRIBED') onConnectionState?.('HEALTHY');
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') onConnectionState?.('DEGRADED');
          else onConnectionState?.('CONNECTING');
        });
    })
    .catch(() => {
      if (!disposed) onConnectionState?.('DEGRADED');
    });

  return () => {
    disposed = true;
    window.clearTimeout(timer);
    if (channel) void supabase.removeChannel(channel);
  };
}
