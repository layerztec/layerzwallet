import { CachedTokenInfo } from '../types/token-info';

/** An incoming RGB transfer as the Receive screen shows it. */
export interface RgbIncoming {
  id: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Base units that arrived. */
  delta: string;
  /** False while the transfer waits for its confirmation and cannot be spent. */
  confirmed: boolean;
}

export type RgbBalanceSnapshot = Map<string, { spendable: bigint; total: bigint }>;

const units = (value: string | undefined): bigint => BigInt(value && /^\d+$/.test(value) ? value : '0');

export function snapshotRgbBalances(tokens: CachedTokenInfo[]): RgbBalanceSnapshot {
  const snapshot: RgbBalanceSnapshot = new Map();
  for (const t of tokens) {
    const spendable = units(t.balance);
    snapshot.set(t.id, { spendable, total: spendable + units(t.pendingBalance) });
  }
  return snapshot;
}

/**
 * Compares the asset list with the one taken when the screen opened. An
 * accepted transfer first shows up as pending (not spendable), and moves to
 * the spendable balance after its confirmation. Pass the transfer already on
 * screen as `watching` to learn when it gets there.
 */
export function detectRgbIncoming(initial: RgbBalanceSnapshot, tokens: CachedTokenInfo[], watching?: RgbIncoming): RgbIncoming | undefined {
  const now = snapshotRgbBalances(tokens);
  if (watching) {
    const before = initial.get(watching.id)?.spendable ?? 0n;
    const confirmed = (now.get(watching.id)?.spendable ?? 0n) - before >= BigInt(watching.delta);
    return confirmed === watching.confirmed ? watching : { ...watching, confirmed };
  }
  for (const t of tokens) {
    const before = initial.get(t.id) ?? { spendable: 0n, total: 0n };
    const cur = now.get(t.id)!;
    const delta = cur.total - before.total;
    if (delta > 0n) {
      return { id: t.id, symbol: t.symbol, name: t.name, decimals: t.decimals, delta: delta.toString(), confirmed: cur.spendable - before.spendable >= delta };
    }
  }
  return undefined;
}
