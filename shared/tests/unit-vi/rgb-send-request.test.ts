import { describe, expect, it } from 'vitest';

import { RgbWallet } from '../../class/wallets/rgb-wallet';
import { isRgbRequest, planRgbSend } from '../../modules/rgb-send-request';
import { NETWORK_RGB_TESTNET } from '../../types/networks';
import { CachedTokenInfo } from '../../types/token-info';

const token = (id: string, balance: string | undefined, symbol = id.toUpperCase()): CachedTokenInfo => ({ id, chainId: 0, name: `${symbol} name`, symbol, decimals: 6, balance });

const USDT = token('usdt', '5000000', 'USDT');
const USDT_ZERO = token('usdt', '0', 'USDT');
const GOLD = token('gold', '300', 'GOLD');
const EMPTY = token('empty', '0', 'EMPTY');
const NOW = 1_800_000_000_000;

describe('isRgbRequest', () => {
  it.each(['rgb:~/~/~/bcrt:utxob:abc', 'utxob:abcdefghij', 'RGB:~/~/~/x', 'Rgb:x', 'UTXOB:x', '  rgb:x', '\nrgb:x\n'])('takes %j for a request', (text) => {
    expect(isRgbRequest(text)).toBe(true);
  });

  it.each(['', 'tb1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpqqenm', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'bitcoin:tb1p?amount=1', 'orgb:x', 'rgb'])(
    'takes %j for no request',
    (text) => {
      expect(isRgbRequest(text)).toBe(false);
    }
  );

  // The send screens and the fee estimate must agree with the address check:
  // a string it lets through as a request can never be priced or sent as bitcoin.
  it.each(['RGB:~/~/~/bcrt:utxob:abcdefgh', '  rgb:~/~/~/wvout:abcdefgh  ', 'UTXOB:abcdefghijkl'])('agrees with the wallet on %j', (text) => {
    expect(RgbWallet.isAddressValid(text, NETWORK_RGB_TESTNET)).toBe(true);
    expect(isRgbRequest(text)).toBe(true);
  });

  it('prices an upper-case request as an asset transfer', () => {
    const asAsset = RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'rgb:~/~/~/wvout:abcdefgh');
    expect(RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, ' RGB:~/~/~/wvout:abcdefgh')).toEqual(asAsset);
    expect(asAsset.witnessOutputSats).toBeGreaterThan(0);
    expect(asAsset.feeSats).toBeGreaterThan(RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'tb1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpqqenm').feeSats);
  });
});

describe('planRgbSend', () => {
  describe('a request that names its asset', () => {
    it('sends that asset, with the amount left to the sender', () => {
      expect(planRgbSend({ assetId: 'usdt' }, [GOLD, USDT])).toEqual({ kind: 'send', token: USDT, amountBase: undefined });
    });

    it('sends the amount the request names', () => {
      expect(planRgbSend({ assetId: 'usdt', amount: 1_500_000 }, [USDT])).toEqual({ kind: 'send', token: USDT, amountBase: 1_500_000n });
    });

    it('sends the whole balance when the request names exactly that', () => {
      expect(planRgbSend({ assetId: 'usdt', amount: 5_000_000 }, [USDT])).toEqual({ kind: 'send', token: USDT, amountBase: 5_000_000n });
    });

    it('refuses an amount above the balance', () => {
      expect(planRgbSend({ assetId: 'usdt', amount: 5_000_001 }, [USDT])).toEqual({ kind: 'refused', reason: 'Not enough USDT' });
    });

    it('refuses an asset the wallet has never seen', () => {
      expect(planRgbSend({ assetId: 'other' }, [USDT])).toEqual({ kind: 'refused', reason: 'This request asks for an asset this wallet does not hold.' });
    });

    it('refuses an asset the wallet knows but holds none of', () => {
      expect(planRgbSend({ assetId: 'usdt' }, [USDT_ZERO, GOLD])).toEqual({ kind: 'refused', reason: 'This wallet holds no USDT to send.' });
    });

    it('refuses an asset whose balance is not loaded', () => {
      expect(planRgbSend({ assetId: 'usdt' }, [token('usdt', undefined, 'USDT')])).toEqual({ kind: 'refused', reason: 'This wallet holds no USDT to send.' });
    });

    it('names an asset without a ticker by its name', () => {
      expect(planRgbSend({ assetId: 'x' }, [{ ...token('x', '0'), symbol: '', name: 'Collectible' }])).toEqual({ kind: 'refused', reason: 'This wallet holds no Collectible to send.' });
    });

    it('goes with the asset the user chose when it is the same one', () => {
      expect(planRgbSend({ assetId: 'usdt' }, [GOLD, USDT], 'usdt')).toEqual({ kind: 'send', token: USDT, amountBase: undefined });
    });

    // The screen was opened to send one asset, or the user tapped one: a
    // request for another one never switches it quietly.
    it('refuses when the user chose a different asset', () => {
      expect(planRgbSend({ assetId: 'usdt', amount: 10 }, [GOLD, USDT], 'gold')).toEqual({ kind: 'refused', reason: 'This request asks for a different asset.' });
    });

    it('refuses when the user chose an asset the wallet does not know', () => {
      expect(planRgbSend({ assetId: 'gold' }, [GOLD], 'usdt')).toEqual({ kind: 'refused', reason: 'This request asks for a different asset.' });
    });
  });

  describe('a request that leaves the asset to the sender', () => {
    it('sends the only asset the wallet can send', () => {
      expect(planRgbSend({}, [USDT])).toEqual({ kind: 'send', token: USDT, amountBase: undefined });
    });

    it('does not count an asset known at zero: one asset with a balance is still the only one', () => {
      expect(planRgbSend({}, [USDT_ZERO, EMPTY, GOLD])).toEqual({ kind: 'send', token: GOLD, amountBase: undefined });
    });

    it('asks the user to pick when the wallet can send several, and offers only those', () => {
      expect(planRgbSend({ amount: 7 }, [USDT, EMPTY, GOLD])).toEqual({ kind: 'pick', tokens: [USDT, GOLD], amountBase: 7n });
    });

    it('sends the asset the user chose', () => {
      expect(planRgbSend({}, [USDT, GOLD], 'gold')).toEqual({ kind: 'send', token: GOLD, amountBase: undefined });
    });

    it('refuses an amount above the balance of the chosen asset', () => {
      expect(planRgbSend({ amount: 301 }, [USDT, GOLD], 'gold')).toEqual({ kind: 'refused', reason: 'Not enough GOLD' });
    });

    it('refuses an amount above the balance of the only asset', () => {
      expect(planRgbSend({ amount: 301 }, [GOLD])).toEqual({ kind: 'refused', reason: 'Not enough GOLD' });
    });

    it('refuses on a wallet that holds nothing', () => {
      expect(planRgbSend({}, [])).toEqual({ kind: 'refused', reason: 'This wallet holds no assets to send.' });
    });

    // A new wallet knows USDT at balance zero: it has an asset, and nothing to send.
    it('refuses on a wallet that only knows assets at zero', () => {
      expect(planRgbSend({}, [USDT_ZERO])).toEqual({ kind: 'refused', reason: 'This wallet holds no assets to send.' });
    });

    it('refuses a chosen asset the wallet holds none of, by name', () => {
      expect(planRgbSend({}, [USDT_ZERO, GOLD], 'usdt')).toEqual({ kind: 'refused', reason: 'This wallet holds no USDT to send.' });
    });

    it('refuses a chosen asset the wallet has never seen', () => {
      expect(planRgbSend({}, [GOLD], 'usdt')).toEqual({ kind: 'refused', reason: 'This wallet holds none of this asset to send.' });
    });
  });

  describe('expiry', () => {
    it('refuses an expired request before anything else', () => {
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: NOW / 1000 - 1 }, [USDT], undefined, NOW)).toEqual({
        kind: 'refused',
        reason: 'This payment request has expired. Ask the receiver for a new one.',
      });
      expect(planRgbSend({ expirationTimestamp: NOW / 1000 - 1 }, [], undefined, NOW).kind).toBe('refused');
    });

    it('refuses a request at the second it expires', () => {
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: NOW / 1000 }, [USDT], undefined, NOW).kind).toBe('refused');
    });

    it('takes a request that expires later', () => {
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: NOW / 1000 + 1 }, [USDT], undefined, NOW).kind).toBe('send');
    });

    it('takes a request without an expiry, in each way the engine writes that', () => {
      expect(planRgbSend({ assetId: 'usdt' }, [USDT], undefined, NOW).kind).toBe('send');
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: 0 }, [USDT], undefined, NOW).kind).toBe('send');
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: null }, [USDT], undefined, NOW).kind).toBe('send');
    });

    it('uses the clock when no time is given', () => {
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: Date.now() / 1000 + 3600 }, [USDT]).kind).toBe('send');
      expect(planRgbSend({ assetId: 'usdt', expirationTimestamp: Date.now() / 1000 - 3600 }, [USDT]).kind).toBe('refused');
    });
  });
});
