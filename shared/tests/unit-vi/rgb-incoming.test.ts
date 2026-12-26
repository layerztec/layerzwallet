import { describe, expect, it } from 'vitest';

import { detectRgbIncoming, snapshotRgbBalances } from '../../modules/rgb-incoming';
import { CachedTokenInfo } from '../../types/token-info';

const token = (balance: string, pendingBalance?: string): CachedTokenInfo => ({ id: 'rgb:a', chainId: 1, name: 'Asset', symbol: 'AST', decimals: 2, balance, pendingBalance });

describe('detectRgbIncoming', () => {
  it('sees nothing while balances stay the same', () => {
    const initial = snapshotRgbBalances([token('100')]);
    expect(detectRgbIncoming(initial, [token('100')])).toBeUndefined();
  });

  it('reports an accepted transfer as not confirmed while it is pending', () => {
    const initial = snapshotRgbBalances([token('100')]);
    expect(detectRgbIncoming(initial, [token('100', '25')])).toMatchObject({ id: 'rgb:a', delta: '25', confirmed: false });
  });

  it('reports an asset the wallet never held', () => {
    expect(detectRgbIncoming(snapshotRgbBalances([]), [token('0', '7')])).toMatchObject({ delta: '7', confirmed: false });
  });

  it('turns confirmed when the amount reaches the spendable balance', () => {
    const initial = snapshotRgbBalances([token('100')]);
    const first = detectRgbIncoming(initial, [token('100', '25')])!;
    expect(detectRgbIncoming(initial, [token('100', '25')], first)).toBe(first);
    expect(detectRgbIncoming(initial, [token('125')], first)).toMatchObject({ delta: '25', confirmed: true });
  });

  it('is confirmed at once when the amount is already spendable', () => {
    const initial = snapshotRgbBalances([token('100')]);
    expect(detectRgbIncoming(initial, [token('125')])).toMatchObject({ delta: '25', confirmed: true });
  });

  it('ignores a pending amount that was there when the screen opened', () => {
    const initial = snapshotRgbBalances([token('100', '5')]);
    expect(detectRgbIncoming(initial, [token('100', '5')])).toBeUndefined();
    expect(detectRgbIncoming(initial, [token('105')])).toBeUndefined();
  });
});
