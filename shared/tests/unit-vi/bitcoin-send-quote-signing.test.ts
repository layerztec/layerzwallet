/**
 * Regression tests for the MCP Bitcoin send bug: "Can not finalize input #0".
 *
 * Root cause: `lazyInitWallet` created the Bitcoin watch-only wallet from an account-specific xpub
 * (derived at m/84'/0'/{account}') but never set the wallet's derivation path, so the inner HD wallet
 * kept the class default m/84'/0'/0'. The PSBT built by getSendQuote then embedded bip32Derivation
 * paths for account 0, and executeSendQuote derived the wrong keys from the mnemonic — every
 * signInput failed (and was silently swallowed), so finalizeAllInputs() blew up.
 *
 * The MCP tools use account MCP_BALANCE_ACCOUNT_NUMBER (4141, the "AI Agent" account), which is why
 * this only surfaced there: account 0 happens to match the default path.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { MCP_BALANCE_ACCOUNT_NUMBER } from '../../hooks/AccountNumberContext';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { WatchOnlyWallet } from '../../class/wallets/watch-only-wallet';
import { WalletSerializer } from '../../modules/wallet-serializer';
import { clearWalletCache, lazyInitWallet, saveBitcoinXpubs, saveWalletState, setMasterSeed } from '../../modules/wallet-utils';
import { IStorage, STORAGE_KEY_BTC_XPUB, getSerializedStorageKey } from '../../types/IStorage';
import { NETWORK_BITCOIN } from '../../types/networks';

const { mockBroadcastV2, mockConnectMain } = vi.hoisted(() => ({
  mockBroadcastV2: vi.fn(),
  mockConnectMain: vi.fn(),
}));
vi.mock('../../blue_modules/BlueElectrum', () => ({
  broadcastV2: mockBroadcastV2,
  connectMain: mockConnectMain,
  mainConnected: true,
}));

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// A second seed, standing in for the one a persisted wallet was created from before the seed changed.
const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
// P2WPKH example address from BIP173 — just a valid mainnet receiver.
const RECEIVER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

function makeMemStorage(): IStorage {
  const m = new Map<string, string>();
  return {
    getItem: async (k: string) => m.get(k) ?? '',
    setItem: async (k: string, v: string) => {
      m.set(k, v);
    },
  } as IStorage;
}

function zpubOf(mnemonic: string, accountNumber: number): string {
  const hd = new HDSegwitBech32Wallet();
  hd.setSecret(mnemonic);
  hd.setDerivationPath(`m/84'/0'/${accountNumber}'`);
  return hd.getXpub();
}

async function persistWallet(storage: IStorage, zpub: string, accountNumber: number) {
  const wallet = new WatchOnlyWallet();
  wallet.setSecret(zpub);
  wallet.init();
  await storage.setItem(getSerializedStorageKey(NETWORK_BITCOIN, accountNumber), await WalletSerializer.serialize(wallet));
}

beforeEach(async () => {
  vi.clearAllMocks();
  await clearWalletCache();
  await setMasterSeed(MNEMONIC);
  mockBroadcastV2.mockResolvedValue('ok');
  mockConnectMain.mockResolvedValue(undefined);
});

describe('lazyInitWallet bitcoin derivation path', () => {
  it('pins the derivation path to the account on a freshly created wallet', async () => {
    const storage = makeMemStorage();
    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, MCP_BALANCE_ACCOUNT_NUMBER, storage, storage)) as WatchOnlyWallet;
    expect(wallet.getDerivationPath()).toBe(`m/84'/0'/${MCP_BALANCE_ACCOUNT_NUMBER}'`);
  });

  it('pins the derivation path on a wallet restored from storage (stored by an older build with the default path)', async () => {
    const storage = makeMemStorage();

    // Simulate a wallet persisted by an older build: account-1 xpub, but inner HD wallet kept the
    // class-default derivation path m/84'/0'/0'.
    const hd = new HDSegwitBech32Wallet();
    hd.setSecret(MNEMONIC);
    hd.setDerivationPath("m/84'/0'/1'");
    const stale = new WatchOnlyWallet();
    stale.setSecret(hd.getXpub());
    stale.init();
    expect(stale.getDerivationPath()).toBe("m/84'/0'/0'"); // the stale default
    await storage.setItem(getSerializedStorageKey(NETWORK_BITCOIN, 1), await WalletSerializer.serialize(stale));

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, 1, storage, storage)) as WatchOnlyWallet;
    expect(wallet.getDerivationPath()).toBe("m/84'/0'/1'");
  });
});

describe('executeSendQuote signing for a non-zero account', () => {
  it('signs and broadcasts a quote built for the MCP (AI Agent) account', async () => {
    const storage = makeMemStorage();
    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, MCP_BALANCE_ACCOUNT_NUMBER, storage, storage)) as WatchOnlyWallet;

    // Fabricate a UTXO on the wallet's first external address and build the PSBT exactly like
    // getSendQuote does (createTransaction on a watch-only wallet skips signing).
    const hdInstance = wallet._hdWalletInstance!;
    const utxos = [
      {
        txid: 'aa'.repeat(32),
        vout: 0,
        value: 100000,
        address: hdInstance._getExternalAddressByIndex(0),
      },
    ];
    const changeAddress = hdInstance._getInternalAddressByIndex(0);
    const { fee, psbt } = wallet.createTransaction(utxos, [{ address: RECEIVER, value: 50000 }], 1, changeAddress);

    const quote = {
      request: { toAddress: RECEIVER, amount: '50000', feeRate: 1 },
      fee: String(fee),
      feeTicker: 'BTC',
      _prepared: { psbt },
    };

    const txid = await wallet.executeSendQuote(quote, MNEMONIC, MCP_BALANCE_ACCOUNT_NUMBER);

    expect(txid).toMatch(/^[0-9a-f]{64}$/);
    expect(mockBroadcastV2).toHaveBeenCalledTimes(1);
  });
});

/**
 * A wallet persisted under one seed can still be in storage after the seed changed (a new wallet created
 * over leftover app storage). Restoring it shows addresses the current seed can't sign for:
 * "Could not sign input #0 (...): Can not sign for this input with the key ...".
 */
describe('lazyInitWallet bitcoin wallet left over from another seed', () => {
  it('replaces it with the wallet of the current seed, so a send can be signed', async () => {
    const storage = makeMemStorage();
    await persistWallet(storage, zpubOf(OTHER_MNEMONIC, 0), 0);
    await saveBitcoinXpubs(storage, MNEMONIC); // what creating or importing a seed does

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;

    const hdInstance = wallet._hdWalletInstance!;
    const utxos = [{ txid: 'aa'.repeat(32), vout: 0, value: 100000, address: hdInstance._getExternalAddressByIndex(1) }];
    const { fee, psbt } = wallet.createTransaction(utxos, [{ address: RECEIVER, value: 50000 }], 1, hdInstance._getInternalAddressByIndex(0));
    const quote = { request: { toAddress: RECEIVER, amount: '50000', feeRate: 1 }, fee: String(fee), feeTicker: 'BTC', _prepared: { psbt } };
    await expect(wallet.executeSendQuote(quote, MNEMONIC, 0)).resolves.toMatch(/^[0-9a-f]{64}$/);
    expect(wallet.getSecret()).toBe(zpubOf(MNEMONIC, 0));
  });

  it('keeps the persisted state of a wallet that matches the seed', async () => {
    const storage = makeMemStorage();
    const first = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;
    first._hdWalletInstance!.next_free_address_index = 7;
    await saveWalletState(storage, first, NETWORK_BITCOIN, 0);
    await clearWalletCache();

    const restored = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;

    expect(restored.getNextFreeAddressIndex()).toBe(7);
  });

  it('keeps a persisted wallet when there is no xpub to check it against', async () => {
    const storage = makeMemStorage();
    const zpub = zpubOf(MNEMONIC, 0);
    await persistWallet(storage, zpub, 0);
    await setMasterSeed('');

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpub);
  });

  it('drops a wallet cached under a seed that got replaced', async () => {
    const storage = makeMemStorage();
    await setMasterSeed(OTHER_MNEMONIC);
    await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage);
    await saveBitcoinXpubs(storage, MNEMONIC);
    await setMasterSeed(MNEMONIC);

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpubOf(MNEMONIC, 0));
  });

  it('drops a wallet cached while no seed was loaded once a seed is set', async () => {
    const storage = makeMemStorage();
    const account = MCP_BALANCE_ACCOUNT_NUMBER;
    await storage.setItem(STORAGE_KEY_BTC_XPUB + account, zpubOf(OTHER_MNEMONIC, account));
    await setMasterSeed('');
    await lazyInitWallet(NETWORK_BITCOIN, account, storage, storage);
    await setMasterSeed(MNEMONIC);

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, account, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpubOf(MNEMONIC, account));
  });

  it('drops a wallet cached under a seed that was unloaded before the next one was set', async () => {
    const storage = makeMemStorage();
    await setMasterSeed(OTHER_MNEMONIC);
    await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage);
    await setMasterSeed('');
    await saveBitcoinXpubs(storage, MNEMONIC);
    await setMasterSeed(MNEMONIC);

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, 0, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpubOf(MNEMONIC, 0));
  });

  it('re-derives the xpub of an account that saveBitcoinXpubs does not cover', async () => {
    const storage = makeMemStorage();
    const account = MCP_BALANCE_ACCOUNT_NUMBER;
    await storage.setItem(STORAGE_KEY_BTC_XPUB + account, zpubOf(OTHER_MNEMONIC, account));
    await persistWallet(storage, zpubOf(OTHER_MNEMONIC, account), account);

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, account, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpubOf(MNEMONIC, account));
  });

  it('uses the stored xpub of such an account while the seed is not loaded', async () => {
    const storage = makeMemStorage();
    const account = MCP_BALANCE_ACCOUNT_NUMBER;
    const zpub = zpubOf(MNEMONIC, account);
    await storage.setItem(STORAGE_KEY_BTC_XPUB + account, zpub);
    await setMasterSeed('');

    const wallet = (await lazyInitWallet(NETWORK_BITCOIN, account, storage, storage)) as WatchOnlyWallet;

    expect(wallet.getSecret()).toBe(zpub);
  });
});
