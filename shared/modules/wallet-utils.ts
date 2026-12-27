import assert from 'assert';

import { validateMnemonic } from '../blue_modules/bip39';
import { EvmWallet } from '../class/evm-wallet';
import { ArkWallet } from '../class/wallets/ark-wallet';
import { BreezWallet, getBreezNetwork } from '../class/wallets/breez-wallet';
import { HDSegwitBech32Wallet } from '../class/wallets/hd-segwit-bech32-wallet';
import { LegacyWallet } from '../class/wallets/legacy-wallet';
import { RgbTestnetOffError, RgbWallet } from '../class/wallets/rgb-wallet';
import { SparkWallet } from '../class/wallets/spark-wallet';
import { StacksWallet } from '../class/wallets/stacks-wallet';
import { WatchOnlyWallet } from '../class/wallets/watch-only-wallet';
import { IStorage, STORAGE_KEY_BTC_XPUB, STORAGE_KEY_EVM_XPUB, STORAGE_KEY_SETTINGS, getSerializedStorageKey } from '../types/IStorage';
import {
  NETWORK_ALPEN_TESTNET,
  NETWORK_ARK,
  NETWORK_ARK_MUTINYNET,
  NETWORK_BITCOIN,
  NETWORK_CITREA_TESTNET,
  NETWORK_LIQUID,
  NETWORK_LIQUID_TESTNET,
  NETWORK_RGB,
  NETWORK_RGB_TESTNET,
  NETWORK_ROOTSTOCK,
  NETWORK_SEPOLIA,
  NETWORK_SPARK,
  NETWORK_STACKS,
  Networks,
  RGB_MAINNET_ENABLED,
} from '../types/networks';
import { WalletSerializer } from './wallet-serializer';

// cache of master seed after it was decrypted from the storage (with user's password).
let masterSeed: string = '';

// Cache of wallets by network and account number
const cachedWallets: Record<TSupportedLazyInitWalletNetworks, Record<number, TLazyInitedWallets>> = {
  [NETWORK_BITCOIN]: {},
  [NETWORK_SPARK]: {},
  [NETWORK_ARK_MUTINYNET]: {},
  [NETWORK_ARK]: {},
  [NETWORK_LIQUID]: {},
  [NETWORK_LIQUID_TESTNET]: {},
  [NETWORK_STACKS]: {},
  [NETWORK_RGB]: {},
  [NETWORK_RGB_TESTNET]: {},
};

const locks: Record<string, boolean> = {};
// Opens started so far, per lock key, and the last one that failed with its error. A caller that waited for an open
// that failed fails with its error, or with that of a later open that failed before the caller looked again.
const opensStarted: Record<string, number> = {};
const failedOpens: Record<string, { open: number; error: unknown }> = {};

// RGB wallets that are still opening. They are not in the cache yet, and a clear has to close them as well: see clearWalletCache.
const openingRgbWallets = new Set<RgbWallet>();
let cacheClears = 0;

/**
 * Set the master seed after it was decrypted from the storage (with user's password).
 */
export async function setMasterSeed(seed: string): Promise<void> {
  const seedChanged = seed !== masterSeed;
  masterSeed = seed;
  // wallets cached under another seed, or from stored xpubs while none was loaded, must not be handed out for this one
  if (seedChanged) await dropCachedWallets();
}

/**
 * Get the cached master seed
 */
export function getMasterSeed() {
  return masterSeed;
}

// saveBitcoinXpubs() rewrites the xpubs of accounts 0..this every time a seed is saved
const LAST_PREDERIVED_BTC_ACCOUNT = 5;

/**
 * True when the storage holds data of a wallet made from another mnemonic. That data has to be cleared before the given mnemonic is saved.
 */
export async function hasDataOfAnotherWallet(storage: IStorage, mnemonic: string): Promise<boolean> {
  const storedXpub = await storage.getItem(STORAGE_KEY_EVM_XPUB);
  return !!storedXpub && storedXpub !== EvmWallet.mnemonicToXpub(mnemonic);
}

/**
 * Save Bitcoin XPUBs for accounts 0-5 to storage.
 * @param storage Storage instance (LayerzStorage or compatible)
 * @param mnemonic The mnemonic to derive XPUBs from
 */
export async function saveBitcoinXpubs(storage: IStorage, mnemonic: string) {
  for (let accountNum = 0; accountNum <= LAST_PREDERIVED_BTC_ACCOUNT; accountNum++) {
    const btcWallet = new HDSegwitBech32Wallet();
    btcWallet.setSecret(mnemonic);
    btcWallet.setDerivationPath(`m/84'/0'/${accountNum}'`); // BIP84
    const btcXpub = btcWallet.getXpub();
    await storage.setItem(STORAGE_KEY_BTC_XPUB + accountNum, btcXpub);
  }
}

async function ensureBitcoinXpub(storage: IStorage, accountNumber: number): Promise<string> {
  const existing = await storage.getItem(STORAGE_KEY_BTC_XPUB + accountNumber);
  // Accounts above the pre-derived range are only ever written here, so their stored xpub can outlive
  // the seed it came from: use it only while it can't be re-derived.
  if (existing && (accountNumber <= LAST_PREDERIVED_BTC_ACCOUNT || !masterSeed)) return existing;
  if (!masterSeed) throw new Error('No xpub for this account number');
  const btcWallet = new HDSegwitBech32Wallet();
  btcWallet.setSecret(masterSeed);
  btcWallet.setDerivationPath(`m/84'/0'/${accountNumber}'`);
  const xpub = btcWallet.getXpub();
  await storage.setItem(STORAGE_KEY_BTC_XPUB + accountNumber, xpub);
  return xpub;
}

export async function saveWalletState(storage: IStorage, wallet: WatchOnlyWallet, network: Networks, accountNumber: number) {
  try {
    const serialized = await WalletSerializer.serialize(wallet);
    const storageKey = getSerializedStorageKey(network, accountNumber);
    await storage.setItem(storageKey, serialized);
  } catch (error) {
    globalThis.handleError?.(error, 'wallet-utils.ts');
    console.error('Error saving wallet state:', error);
  }
}

export type TSupportedLazyInitWalletNetworks =
  | typeof NETWORK_BITCOIN
  | typeof NETWORK_SPARK
  | typeof NETWORK_LIQUID
  | typeof NETWORK_LIQUID_TESTNET
  | typeof NETWORK_ARK_MUTINYNET
  | typeof NETWORK_STACKS
  | typeof NETWORK_ARK
  | typeof NETWORK_RGB
  | typeof NETWORK_RGB_TESTNET;
export type TLazyInitedWallets = WatchOnlyWallet | SparkWallet | BreezWallet | ArkWallet | StacksWallet | RgbWallet;

/**
 * Initialize and cache a wallet for the given network/account, using serialization if available.
 *
 * @param network Network type ("bitcoin")
 * @param accountNumber Account index
 * @param storage Storage instance (LayerzStorage or compatible)
 * @param secureStorage
 * @returns The initialized wallet instance
 */
export async function lazyInitWallet(network: TSupportedLazyInitWalletNetworks, accountNumber: number, storage: IStorage, secureStorage: IStorage): Promise<TLazyInitedWallets> {
  if (![NETWORK_BITCOIN, NETWORK_SPARK, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_ARK_MUTINYNET, NETWORK_ARK, NETWORK_STACKS, NETWORK_RGB, NETWORK_RGB_TESTNET].includes(network)) {
    throw new Error(`Unsupported network for lazyInitWallet: ${network}`);
  }

  if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) {
    // breez sdk doesnt support account numbers, so we hardcode it to 0 so all liquid wallets
    // across accounts are the same
    // @see https://github.com/breez/breez-sdk-liquid/issues/1021
    // FIXME: remove once breez implements it ^^^
    accountNumber = 0;
  }

  if (network === NETWORK_RGB && !RGB_MAINNET_ENABLED) {
    // No screen offers mainnet while it is switched off, but a link into the app can name any network. Refused here, where every wallet is made.
    throw new Error('RGB on Bitcoin mainnet is not available yet.');
  }

  if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
    // The RGB engine takes the whole mnemonic: the adapters have no account to pass. Every accountNumber would open the
    // same wallet, while per-account cache, lock and ledger keys would split its state. Pin to 0 (as for Liquid above).
    accountNumber = 0;
  }

  if (network === NETWORK_RGB_TESTNET && !cachedWallets[network]?.[accountNumber] && !(await testnetsShown(storage))) {
    // Making this wallet creates it and uploads its backup to a server of UTEXO's: it is for a user who turned test
    // networks on. Asked before the cache is looked at, so nothing is awaited between that look and the lock.
    throw new RgbTestnetOffError();
  }

  // cache hit
  if (cachedWallets[network]?.[accountNumber]) {
    return cachedWallets[network][accountNumber];
  }

  // lock so there is no concurrent wallet init:
  const lockKey = `${network}-${accountNumber}`;
  if (locks[lockKey]) {
    // wallet initing is in progress, so we just wait till its inited to return it
    const awaitedOpen = opensStarted[lockKey];
    let c = 0;
    while (!cachedWallets[network]?.[accountNumber]) {
      // The open this call waits for has failed. Waiting on would end in the timeout below, with the wrong reason.
      if (failedOpens[lockKey]?.open >= awaitedOpen) throw failedOpens[lockKey].error;
      if (c++ > 90 /* 45 seconds */) {
        // An RGB wallet that opens slowly is still opening: the lock stays with it, or the next caller makes a second wallet over its engine.
        if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) locks[lockKey] = false;
        throw new Error(`Timeout while waiting for ${network}[${accountNumber}] lock`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500)); // sleep
    }

    locks[lockKey] = false; // release lock
    // cache hit
    return cachedWallets[network][accountNumber]; // return wallet
  }

  // cache miss, instantiating the wallet
  console.log(`lazyInitWallet ${network}[${accountNumber}]...`);

  // setting lock:
  locks[lockKey] = true;
  const thisOpen = (opensStarted[lockKey] = (opensStarted[lockKey] ?? 0) + 1);

  try {
    if (network === NETWORK_SPARK) {
      // we dont save it to storage
      assert(masterSeed, 'Master seed is not available');
      const sw = new SparkWallet();
      sw.setSecret(masterSeed);
      sw.setAccountNumber(accountNumber);
      await sw.init(storage);
      cachedWallets[network][accountNumber] = sw;
      return sw;
    }

    if (network === NETWORK_ARK_MUTINYNET) {
      assert(masterSeed, 'Master seed is not available');
      const aw = new ArkWallet();
      aw.setSecret(masterSeed);
      aw.setAccountNumber(accountNumber);
      aw.setArkadeNetwork(NETWORK_ARK_MUTINYNET);

      await aw.init(storage);
      cachedWallets[network][accountNumber] = aw;
      return aw;
    }

    if (network === NETWORK_ARK) {
      assert(masterSeed, 'Master seed is not available');
      const aw = new ArkWallet();
      aw.setSecret(masterSeed);
      aw.setAccountNumber(accountNumber);
      aw.setArkadeNetwork(NETWORK_ARK);
      await aw.init(storage);
      cachedWallets[network][accountNumber] = aw;
      return aw;
    }

    if (network === NETWORK_STACKS) {
      assert(masterSeed, 'Master seed is not available');
      const sw = new StacksWallet();
      sw.setSecret(masterSeed);
      await sw.init(storage);
      sw.setAccountNumber(accountNumber);
      cachedWallets[network][accountNumber] = sw;
      return sw;
    }

    if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
      assert(masterSeed, 'Master seed is not available');
      const rw = new RgbWallet(network);
      rw.setSecret(masterSeed);
      rw.setAccountNumber(accountNumber);
      const clearsAtStart = cacheClears;
      openingRgbWallets.add(rw);
      try {
        await rw.init(storage);
      } finally {
        openingRgbWallets.delete(rw);
      }
      // It belongs to the wallet that was removed meanwhile, and is closed.
      if (cacheClears !== clearsAtStart) throw new Error('The wallet was cleared while it was opening.');
      cachedWallets[network][accountNumber] = rw;
      return rw;
    }

    if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) {
      // we dont save it to storage
      assert(masterSeed, 'Master seed is not available');
      const bNetwork = getBreezNetwork(network);

      const bw = new BreezWallet(masterSeed, bNetwork);
      // FIXME: account number!!!!!!!!!!!!!!
      cachedWallets[network][accountNumber] = bw;
      return bw;
    }

    // try to restore wallet from the storage
    const storageKey = getSerializedStorageKey(network, accountNumber);
    try {
      const serializedData = await storage.getItem(storageKey);
      if (serializedData) {
        const wallet = await WalletSerializer.deserialize(serializedData);
        // Persisted state can outlive its seed (a wallet created over leftover app storage). Such a wallet
        // hands out addresses the current seed can't sign for, so don't reuse one built from another xpub.
        const xpub = await ensureBitcoinXpub(storage, accountNumber).catch(() => undefined);
        if (!xpub || wallet.getSecret() === xpub) {
          // Wallets persisted by older builds carry the class-default path (m/84'/0'/0') instead of the
          // real account path; PSBT signing derives keys from this metadata, so pin it on every restore.
          if (network === NETWORK_BITCOIN && wallet instanceof WatchOnlyWallet) {
            wallet.setDerivationPath(`m/84'/0'/${accountNumber}'`);
          }
          cachedWallets[network][accountNumber] = wallet;
          return wallet;
        }
      }
    } catch (e) {
      globalThis.handleError?.(e, 'wallet-utils.ts');
      console.error(`Failed to deserialize wallet for ${network} account ${accountNumber}:`, e);
    }
    // create brand new wallet instance
    let wallet: WatchOnlyWallet;
    switch (network) {
      case NETWORK_BITCOIN: {
        const xpub = await ensureBitcoinXpub(storage, accountNumber);
        wallet = new WatchOnlyWallet();
        wallet.setSecret(xpub);
        wallet.init();
        // The xpub above is derived at m/84'/0'/{accountNumber}'. Without this, the inner HD wallet
        // keeps the class default m/84'/0'/0', the PSBT's bip32Derivation paths point at the wrong
        // account, and executeSendQuote can't sign ("Can not finalize input #0").
        wallet.setDerivationPath(`m/84'/0'/${accountNumber}'`);
        break;
      }
      default:
        throw new Error(`Unsupported network: ${network}`);
    }
    cachedWallets[network][accountNumber] = wallet;
    await saveWalletState(storage, wallet, network, accountNumber);
    return wallet;
  } catch (e) {
    globalThis.handleError?.(e, 'wallet-utils.ts');
    console.error(`Failed to initialize wallet for ${network} account ${accountNumber}:`, e);
    failedOpens[lockKey] = { open: thisOpen, error: e };
    throw e;
  } finally {
    locks[lockKey] = false;
  }
}

/** Whether the user turned test networks on, read from where the settings are kept. Anything unreadable counts as off. */
async function testnetsShown(storage: IStorage): Promise<boolean> {
  try {
    return JSON.parse((await storage.getItem(STORAGE_KEY_SETTINGS)) || '{}').showTestnets === 'ON';
  } catch {
    return false;
  }
}

export function lazyInitWalletReady(network: TSupportedLazyInitWalletNetworks, accountNumber: number): boolean {
  // One RGB wallet for every pocket, kept under account 0 (see lazyInitWallet).
  if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) accountNumber = 0;
  return !!cachedWallets[network]?.[accountNumber];
}

export const sanitizeAndValidateMnemonic = (mnemonic: string): string => {
  // Remove extra spaces and newlines
  const sanitizedMnemonic = mnemonic.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

  // Validate mnemonic length
  const words = sanitizedMnemonic.split(' ');
  if (words.length < 12 || words.length > 24) {
    throw new Error('Invalid mnemonic length. It should be 12 to 24 words.');
  }

  // Validate against BIP39 standards
  if (!validateMnemonic(sanitizedMnemonic)) {
    throw new Error('Invalid mnemonic. Please check that all words are correct and from the BIP39 word list.');
  }

  return sanitizedMnemonic;
};

/** The wallet is being removed: forget its seed and drop the wallet cache. */
export const clearWalletCache = async (): Promise<void> => {
  // Screens under the one that clears keep asking for balances: with the seed still here they would make the
  // wallets again, on the storage and the RGB data that were just cleared.
  masterSeed = '';
  await dropCachedWallets();
};

/**
 * Drop the wallet cache, stopping each Arkade wallet's SDK settle poll and watchers first. The seed stays.
 * Awaited so a fresh init() never races the previous instance's `dispose()`.
 */
const dropCachedWallets = async (): Promise<void> => {
  cacheClears += 1;
  // A closed RGB wallet writes nothing.
  openingRgbWallets.forEach((wallet) => wallet.dispose());
  const arkadeWallets: ArkWallet[] = [];
  (Object.keys(cachedWallets) as TSupportedLazyInitWalletNetworks[]).forEach((network) => {
    for (const w of Object.values(cachedWallets[network])) {
      // Arkade wallets stop their SDK poll and watchers; awaited below.
      if (w instanceof ArkWallet) {
        arkadeWallets.push(w);
        continue;
      }
      // Best-effort dispose. Currently only RgbWallet has a dispose().
      const d = (w as unknown as { dispose?: () => void }).dispose;
      if (typeof d === 'function') {
        try {
          d.call(w);
        } catch {
          /* swallow — dispose is best-effort */
        }
      }
    }
    cachedWallets[network] = {};
  });
  await Promise.all(arkadeWallets.map((wallet) => wallet.dispose()));
};

/**
 * Validates an address for a given network
 * @param network The network to validate the address for
 * @param address The address to validate
 * @returns true if the address is valid for the network, false otherwise
 */
export function validateAddress(network: Networks, address: string): boolean {
  try {
    const a = address.trim();
    if (!a) return false;
    switch (network) {
      case NETWORK_BITCOIN:
        return LegacyWallet.isAddressValid(a);
      case NETWORK_LIQUID:
      case NETWORK_LIQUID_TESTNET:
        return BreezWallet.isAddressValid(a);
      case NETWORK_SPARK:
        return SparkWallet.isAddressValid(a);
      case NETWORK_ARK:
      case NETWORK_ARK_MUTINYNET:
        return ArkWallet.isAddressValid(a);
      case NETWORK_STACKS:
        return StacksWallet.isAddressValid(a);
      case NETWORK_RGB:
      case NETWORK_RGB_TESTNET:
        return RgbWallet.isAddressValid(a, network);
      // EVM networks
      case NETWORK_ROOTSTOCK:
      case NETWORK_ALPEN_TESTNET:
      case NETWORK_SEPOLIA:
      case NETWORK_CITREA_TESTNET:
        return EvmWallet.isAddressValid(a);
      default:
        // For unknown networks, return false
        return false;
    }
  } catch (error) {
    globalThis.handleError?.(error, 'wallet-utils.ts');
    // If any error occurs during validation, consider the address invalid
    return false;
  }
}
