/**
 * What the UTXO screen writes under an output that holds an asset: the
 * engine's assignment as it is, and whether it is settled. The mobile engine
 * hands amounts over as bigint, whatever its types say, and JSON.stringify
 * throws on one: that closed the screen as soon as the wallet held an asset.
 */
export function rgbAllocationText(allocation: { assignment?: unknown; settled?: boolean }): string {
  const assignment = JSON.stringify(allocation.assignment, (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
  return `${assignment ?? '(no assignment)'} · ${allocation.settled ? 'settled' : 'pending'}`;
}
