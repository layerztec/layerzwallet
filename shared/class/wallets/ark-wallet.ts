import {
  ArkAddress,
  ArkTransaction,
  ExtendedCoin,
  ExtendedVirtualCoin,
  Ramps,
  SingleKey,
  TxType,
  Wallet,
  pageContracts,
  pageOutpoints,
  pageTransactionHistory,
  utxoEntries,
  type Contract,
  type ContractFilter,
  type ContractRepository,
  type Outpoint,
  type PageRequest,
  type PageResult,
  type TransactionHistoryPageCursor,
  type TransactionHistoryPageFilter,
  type WalletBalance,
  type WalletRepository,
  type WalletState,
} from '@arkade-os/sdk';
import { ExpoIndexerProvider, ExpoOperatorProvider } from '@arkade-os/sdk/adapters/expo';
import ecc from '@bitcoinerlab/secp256k1';
import { createSwapClient, btcOn, REGISTRY_URL, type DiscoveryConfig, type PayResult, type SwapClient } from '@arkade-os/swap';
import { MutationQueue, NamespacedStorage } from './arkade-storage';
import { LayerzAssetSwapRepository, LayerzContractRepository, LayerzWalletRepository, LnurlInvoiceStore, normalizeBolt11 } from './arkade-repositories';
import {
  DEFAULT_RECEIVE_LIMITS,
  LIGHTNING_RECEIVE_TIMEOUT_MESSAGE,
  LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE,
  LNURL_INVOICE_TIMEOUT_MS,
  LNURL_READ_TIMEOUT_MS,
  LnurlReceiverCache,
  lightningReceiveLimits,
  lookUpSettlement,
  requestLnurlInvoice,
  withDeadline,
  withTimeout,
} from './arkade-lightning';
import {
  ARKADE_LIGHTNING_LOCAL_CARDS,
  ARKADE_LIGHTNING_SEND_LIMITS,
  LIGHTNING_SEND_UNAVAILABLE_MESSAGE,
  assertSendCommitted,
  bolt11SendLimits,
  checkInvoice,
  blockingSwapForInvoice,
  maxFeeSats,
  payRefusal,
  type ArkadeLightningNetwork,
} from './arkade-lightning';
import assert from 'assert';
import BIP32Factory from 'bip32';
import * as bip39 from 'bip39';

import { IStorage } from '@shared/types/IStorage';
import { CommonSwap } from '@shared/types/common-swap';
import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import { sleep } from '../../modules/sleep';
import { CommonTokenTransfer, CommonTransaction } from '../../types/common-transaction';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET } from '../../types/networks';
import { CachedTokenInfo } from '../../types/token-info';
import { AbstractHDElectrumWallet } from './abstract-hd-electrum-wallet';
import { createLightningInvoiceResponse, InterfaceLightningWallet, LightningPaymentLimitsResponse } from './interface-lightning-wallet';
import { InterfaceAccountBasedWallet } from './interface-account-based-wallet';
import { InterfaceCanHaveTokens } from './interface-can-have-tokens';

const bip32 = BIP32Factory(ecc);

type ArkadeNetwork = typeof NETWORK_ARK | typeof NETWORK_ARK_MUTINYNET;

type ArkadeNetworkConfig = {
  /** The Arkade operator. Its URL keys the storage namespace (sha256): changing it orphans persisted state. */
  operatorUrl: string;
  /** Lightning: send through `@arkade-os/swap`, receive through an Arkade LNURL server, on one bitcoin network. */
  lightning: { network: ArkadeLightningNetwork; discovery: DiscoveryConfig; lnurlServer: string };
};

const ARKADE_NETWORK_CONFIG: Record<ArkadeNetwork, ArkadeNetworkConfig> = {
  // Temporary pin of the beta-solver. Removing it requires @arkade-os/solver-discovery.
  [NETWORK_ARK]: {
    operatorUrl: 'https://arkade.computer',
    lightning: { network: 'bitcoin', discovery: { localCards: ARKADE_LIGHTNING_LOCAL_CARDS }, lnurlServer: 'https://lnurl.arkade.sh' },
  },
  // an LNURL server runs one operator and doesn't refuse an address it doesn't serve, so mutinynet has its own
  [NETWORK_ARK_MUTINYNET]: {
    operatorUrl: 'https://mutinynet.arkade.sh',
    lightning: { network: 'mutinynet', discovery: { registryUrl: REGISTRY_URL.mutinynet }, lnurlServer: 'https://lnurl.mutinynet.arkade.sh' },
  },
};

const MARKETS_READ_TIMEOUT_MS = 10_000;

let arkadeLightningEnabled = true;

/** Whether this JS context runs Lightning. Only one context may run a swap client over the same storage (decision 14): the extension background turns it off, so the popup owns it. */
export function setArkadeLightningEnabled(enabled: boolean) {
  arkadeLightningEnabled = enabled;
}

const BOOTSTRAP_FLAG = 'bootstrap:restoredV1';

/** 0.4 coin caches are in a format 0.5 doesn't read: wipe them once, the indexer hands every row back. Swaps, contracts and LNURL invoices are never wiped. */
const SDK05_UPGRADE_FLAG = 'upgrade:sdk05V1';

export class ArkWallet extends AbstractHDElectrumWallet implements InterfaceLightningWallet, InterfaceAccountBasedWallet, InterfaceCanHaveTokens {
  private _wallet: Wallet | undefined = undefined;
  private _swapClient: SwapClient | undefined = undefined;
  private _lnurl: { receivers: LnurlReceiverCache; invoices: LnurlInvoiceStore } | undefined = undefined;
  private _lastReceiveLimits: { minSat: number; maxSat: number } | undefined = undefined;
  private _arkadeNetwork: ArkadeNetwork = NETWORK_ARK_MUTINYNET;
  protected _accountNumber: number = 0;
  private _arkTokenBalances: CachedTokenInfo[] = [];
  _lastTokensFetch: number = 0;

  private get _arkadeOperatorUrl(): string {
    return ARKADE_NETWORK_CONFIG[this._arkadeNetwork].operatorUrl;
  }

  setAccountNumber(value: number) {
    this._accountNumber = value;
  }

  /** Arkade operator endpoints come from ARKADE_NETWORK_CONFIG; no URL sniffing anywhere else. */
  setArkadeNetwork(network: ArkadeNetwork) {
    assert(!this._wallet, 'Wallet already initialized');
    this._arkadeNetwork = network;
  }

  _getIdentity() {
    assert(this.secret, 'No secret provided');
    const mnemonic = this.secret;
    const passphrase = this.passphrase;
    const seed = bip39.mnemonicToSeedSync(mnemonic, passphrase);

    const index = 0;
    const internal = 0;
    const accountNumber = this._accountNumber;
    const root = bip32.fromSeed(seed);
    const path = `m/86'/0'/${accountNumber}'/${internal}/${index}`;
    const child = root.derivePath(path);
    assert(child.privateKey, 'Internal error: no private key for child');

    return SingleKey.fromPrivateKey(child.privateKey);
  }

  async init(layerzStorage: IStorage) {
    // A re-init (account switch) must stop the previous SDK instance's settle poll and watchers.
    await this.dispose();

    const identity = this._getIdentity();
    const storage = new NamespacedStorage(layerzStorage, this._arkadeOperatorUrl, this._accountNumber);
    const walletRepository = new LayerzWalletRepository(storage);
    const contractRepository = new LayerzContractRepository(storage);

    // Wipe the 0.4 coin caches BEFORE the SDK boots, so Wallet.create never reads them.
    const needsUpgrade = await this._prepareSdk05Upgrade(storage);

    const wallet = await Wallet.create({
      identity,
      storage: {
        walletRepository,
        contractRepository,
      },
      operatorProvider: new ExpoOperatorProvider(this._arkadeOperatorUrl),
      indexerProvider: new ExpoIndexerProvider(this._arkadeOperatorUrl),
    });
    this._wallet = wallet;
    // no request here: the receiver is claimed on the first receive, so the extension background never reaches the LNURL server
    this._lnurl = {
      receivers: new LnurlReceiverCache(ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning.lnurlServer),
      invoices: new LnurlInvoiceStore(storage),
    };

    if (needsUpgrade) {
      try {
        await wallet.clearSyncCursor();
        await storage.writeJson(SDK05_UPGRADE_FLAG, true);
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
      }
    }

    await this._bootstrapWalletState(storage);
    this._startLightning(wallet, storage);
  }

  /** Start the swap client. Never blocks or fails `init()`: a rejected `ready` is cached by the client, so it is reported and turns sending off. */
  private _startLightning(wallet: Wallet, storage: NamespacedStorage): void {
    if (!arkadeLightningEnabled) return;
    try {
      const client = createSwapClient({
        wallet,
        repository: new LayerzAssetSwapRepository(storage),
        discovery: ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning.discovery,
      });
      this._swapClient = client;
      client.ready.catch(async (error: unknown) => {
        globalThis.handleError?.(error, 'ark-wallet.ts');
        // a dispose() or re-init may have replaced it already
        if (this._swapClient !== client) return;
        this._swapClient = undefined;
        await this._disposeSwapClient(client);
      });
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
    }
  }

  /** One-time 0.4 → 0.5 upgrade: empty the VTXO, UTXO and transaction buckets instead of converting them; `Wallet.create` and `restore()` refill them. */
  private async _prepareSdk05Upgrade(storage: NamespacedStorage): Promise<boolean> {
    try {
      if (await storage.readJson<boolean>(SDK05_UPGRADE_FLAG, false)) return false;
      const addresses = await storage.readTrackedAddresses();
      if (addresses.length > 0) await storage.clearCoinCachesForAddresses(addresses);
      return true;
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
      return false;
    }
  }

  private async _bootstrapWalletState(storage: NamespacedStorage): Promise<void> {
    try {
      if (await storage.readJson<boolean>(BOOTSTRAP_FLAG, false)) return;
      assert(this._wallet, 'Arkade wallet not initialized');
      await this._wallet.restore();
      await storage.writeJson(BOOTSTRAP_FLAG, true);
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
    }
  }

  /**
   * Stop the swap client (first: its drive spends through the wallet), then the SDK wallet. Safe to call
   * before init() or repeatedly. SparkWallet/StacksWallet inherit it as a no-op: they never set `_wallet`.
   */
  async dispose() {
    const client = this._swapClient;
    const wallet = this._wallet;
    this._swapClient = undefined;
    this._wallet = undefined;
    this._lnurl = undefined;
    this._lastReceiveLimits = undefined;
    if (client) await this._disposeSwapClient(client);
    if (wallet) {
      try {
        await wallet.dispose();
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
      }
    }
  }

  /** Never throws. */
  private async _disposeSwapClient(client: SwapClient): Promise<void> {
    try {
      await client[Symbol.asyncDispose]();
    } catch (error) {
      globalThis.handleError?.(error, 'ark-wallet.ts');
    }
  }

  async getOffchainBalance() {
    assert(this._wallet, 'Arkade wallet not initialized');

    const balance = await this._wallet.getBalance();
    await this._populateArkTokenCacheFromWalletBalance(balance);
    this._lastBalanceFetch = Date.now();
    // decision 6: available + recoverable; boarding is excluded so a settling refill isn't counted twice
    return balance.available + balance.recoverable;
  }

  async resyncFromIndexer() {
    assert(this._wallet, 'Arkade wallet not initialized');
    await this._wallet.restore();
    return this.getOffchainBalance();
  }

  private async _populateArkTokenCacheFromWalletBalance(balance: WalletBalance): Promise<void> {
    assert(this._wallet, 'Arkade wallet not initialized');
    const assets = balance.assets ?? [];
    const cached: CachedTokenInfo[] = [];

    for (const { assetId, amount } of assets) {
      if (amount <= 0) continue;

      let name = `${assetId.slice(0, 16)}…`;
      let symbol = '';
      let decimals = 0;
      let logoURI: string | undefined;

      try {
        const details = await this._wallet.assetManager.getAssetDetails(assetId);
        const m = details?.metadata;
        if (m) {
          if (typeof m.name === 'string' && m.name.length > 0) name = m.name;
          if (typeof m.ticker === 'string' && m.ticker.length > 0) symbol = m.ticker;
          if (typeof m.decimals === 'number') decimals = m.decimals;
          if (typeof m.icon === 'string' && m.icon.length > 0) logoURI = m.icon;
        }
      } catch (error) {
        globalThis.handleError?.(error, 'ark-wallet.ts');
      }

      if (!symbol) symbol = 'ASSET';

      cached.push({
        id: assetId,
        chainId: 0,
        name,
        decimals,
        symbol,
        logoURI,
        balance: String(amount),
      });
    }

    this._arkTokenBalances = cached;
    this._lastTokensFetch = Date.now();
  }

  async fetchTokenBalances(): Promise<void> {
    if (this._lastBalanceFetch > 0 && Date.now() - this._lastBalanceFetch > 5_000) {
      // tokens are fetched in `getOffchainBalance`, but since it was called a long time ago lets call it again
      // so we wont have stale data
      await this.getOffchainBalance();
    }
  }

  getTokenBalances(): CachedTokenInfo[] {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');
    return this._arkTokenBalances;
  }

  async transferToken(tokenId: string, amount: bigint, address: string, _memo?: string): Promise<string> {
    assert(this._wallet, 'Arkade wallet not initialized');
    if (amount < 0n) throw new Error('Invalid amount');

    return await this._wallet.send({
      address,
      assets: [{ assetId: tokenId, amount }],
    });
  }

  async pay(address: string, amount: number): Promise<string> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');
    return await this._wallet.send({
      address,
      amount,
    });
  }

  async getOffchainReceiveAddress(): Promise<string> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');
    return this._wallet.getAddress();
  }

  async getCommonTransactions(): Promise<CommonTransaction[]> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');

    const transactions = await this._wallet.getTransactionHistory();

    const commonTransactions: CommonTransaction[] = [];

    for (const transaction of transactions) {
      if (!transaction.key.arkTxid) continue; // virtual transactions only; `arkTxid` is the SDK field

      const rawCreatedAt = transaction.createdAt ?? 0; // 0 when tx is still pending
      const isPending = rawCreatedAt === 0;
      const createdAt = isPending ? new Date().getTime() : rawCreatedAt;
      const timestamp = Math.floor(createdAt / 1000);

      const tokenTransfers: CommonTokenTransfer[] = [];

      for (const a of transaction.assets || []) {
        const aDetails = await this._wallet.assetManager.getAssetDetails(a.assetId);
        tokenTransfers.push({
          tokenId: a.assetId,
          amount: Number(a.amount),
          decimals: aDetails.metadata?.decimals || 0,
          name: aDetails.metadata?.name,
          symbol: aDetails.metadata?.ticker,
          logoURI: aDetails.metadata?.icon,
        });
      }

      commonTransactions.push({
        network: this._arkadeNetwork,
        txid: transaction.key.arkTxid,
        timestamp,
        direction: transaction.type === TxType.TxSent ? 'send' : 'receive',
        amount: transaction.amount,
        tokenTransfers,
        status: isPending ? 'pending' : 'confirmed',
        confirmations: isPending ? 0 : 1,
      });
    }

    return commonTransactions;
  }

  /** A BOLT11 from the LNURL server, stored before it is returned so the paid check survives a restart. `memo` is dropped: the server mints the invoice. An unreadable store fails before the server is touched. */
  async createLightningInvoice(amountSats: number, _memo: string): Promise<createLightningInvoiceResponse> {
    if (!Number.isSafeInteger(amountSats) || amountSats <= 0) throw new Error('Amount must be a whole number of sats above 0');
    const { invoices } = this._requireLnurl();
    await invoices.assertReadable();
    const { network } = ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning;
    // the deadline only stops this call waiting: the claim is shared and `requestInvoice` can't be aborted
    const minted = (async () => requestLnurlInvoice(await (await this._lnurlReceiver()).payRequest(), amountSats, network))();
    const { invoice, serviceFeeSat, issued } = await withDeadline(minted, LNURL_INVOICE_TIMEOUT_MS, LIGHTNING_RECEIVE_TIMEOUT_MESSAGE);
    await invoices.save(issued);
    return { invoice, serviceFeeSat };
  }

  /** Never throws. */
  async fetchLightningLimits(): Promise<LightningPaymentLimitsResponse> {
    const [receive, send] = await Promise.all([this._receiveLimits(), this._sendLimits()]);
    return {
      receive: { ...receive, maxZeroConfSat: 0 },
      send: { ...send, maxZeroConfSat: 0 },
    };
  }

  private _requireLnurl() {
    if (!this._wallet || !this._lnurl) throw new Error('Arkade wallet not initialized');
    return this._lnurl;
  }

  private _lnurlReceiver() {
    if (!arkadeLightningEnabled) throw new Error(LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE);
    const { receivers } = this._requireLnurl();
    assert(this._wallet, 'Arkade wallet not initialized');
    return receivers.get(this._wallet);
  }

  /** The receive bounds from the LNURL server; on failure the last ones read, else the defaults. */
  private async _receiveLimits(): Promise<{ minSat: number; maxSat: number }> {
    const fallback = { ...(this._lastReceiveLimits ?? DEFAULT_RECEIVE_LIMITS) };
    if (!arkadeLightningEnabled || !this._wallet || !this._lnurl) return fallback;
    try {
      const read = (async () => lightningReceiveLimits(await (await this._lnurlReceiver()).payRequest()))();
      const limits = await withTimeout(read, LNURL_READ_TIMEOUT_MS);
      if (!limits) return fallback;
      this._lastReceiveLimits = limits;
      return { ...limits };
    } catch (error) {
      console.log('ARKADE lightning receive limits error:', error);
      return fallback;
    }
  }

  /** Mainnet: the pinned card's market. Mutinynet: the registry's `bolt11` markets, else the card. */
  private async _sendLimits(): Promise<{ minSat: number; maxSat: number }> {
    const client = this._swapClient;
    if (this._arkadeNetwork === NETWORK_ARK || !client) return ARKADE_LIGHTNING_SEND_LIMITS;
    try {
      const markets = await withTimeout(client.markets(), MARKETS_READ_TIMEOUT_MS);
      return (markets && bolt11SendLimits(markets)) || ARKADE_LIGHTNING_SEND_LIMITS;
    } catch (error) {
      console.log('ARKADE lightning markets read error:', error);
      return ARKADE_LIGHTNING_SEND_LIMITS;
    }
  }

  async isInvoicePaid(invoice: string): Promise<boolean> {
    const issued = await this._requireLnurl().invoices.findByBolt11(normalizeBolt11(invoice));
    return issued ? this.isInvoicePaidByHash(issued.paymentHash) : false;
  }

  /** A stored paid mark answers with no request; otherwise one look at the verify URL, even once expired. Anything not settled is `false`. */
  async isInvoicePaidByHash(preimageHash: string): Promise<boolean> {
    const { invoices } = this._requireLnurl();
    const issued = await invoices.get(preimageHash);
    if (!issued) return false;
    if (issued.paid) return true;
    if (!arkadeLightningEnabled) return false;

    const settled = await lookUpSettlement(issued);
    if (!settled) return false;
    try {
      await invoices.markPaid(issued.paymentHash, settled.preimage);
    } catch (error) {
      // it is paid either way; the next check asks the server again
      globalThis.handleError?.(error, 'ark-wallet.ts');
    }
    return true;
  }

  /** Pay a BOLT11 through Arkade's solver. `true` once the swap is committed (the operator took our transaction); the claim or a refund comes later through the swap client. */
  async payLightningInvoice(invoice: string, maxFeePercentage: number = 1): Promise<boolean> {
    const client = this._swapClient;
    if (!client) throw new Error(LIGHTNING_SEND_UNAVAILABLE_MESSAGE);
    const { network } = ARKADE_NETWORK_CONFIG[this._arkadeNetwork].lightning;

    const checked = checkInvoice(invoice, network);
    if (await this._lnurl?.invoices.get(checked.paymentHash)) throw new Error('This invoice was created by this wallet');
    // send limits only: the receive ones would claim an LNURL receiver
    const limits = await this._sendLimits();
    if (checked.sats < limits.minSat) throw new Error(`Minimum you can send is ${limits.minSat} sat`);
    if (checked.sats > limits.maxSat) throw new Error(`Maximum you can send is ${limits.maxSat} sat`);
    const previous = await blockingSwapForInvoice(client, checked);
    if (previous?.paid) throw new Error('This invoice is already paid');
    if (previous) throw new Error(`This invoice already has a payment in progress (${previous.swapId}). Wait for its outcome instead of paying again.`);

    const maxFee = maxFeeSats(checked.sats, maxFeePercentage);
    let swap: Extract<PayResult, { kind: 'swap' }>['swap'];
    try {
      const result = await client.pay(checked.invoice, { maxFee: { amount: maxFee, asset: btcOn('arkade', network) } });
      if (result.kind !== 'swap') throw new Error('Internal error: a Lightning invoice was paid without a swap');
      swap = result.swap;
    } catch (error) {
      throw payRefusal(error, { sats: checked.sats, maxFee, limits });
    }
    assertSendCommitted(swap);
    return true;
  }

  allowLightning() {
    return !!this._swapClient;
  }

  async getOnchainDepositAddress(): Promise<string> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');

    return await this._wallet.getBoardingAddress();
  }

  async getCommonSwaps(): Promise<CommonSwap[]> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');
    if (!BlueElectrum.mainConnected) await BlueElectrum.connectMain();

    const swaps: CommonSwap[] = [];
    const network = this._arkadeNetwork;
    const transactions = await this._wallet.getTransactionHistory();

    // unclaimed swaps
    const unclaimedTxs = transactions.filter((tx) => tx.key.boardingTxid && !tx.settled);
    const txs1 = await BlueElectrum.multiGetTransactionByTxid([...unclaimedTxs.map((tx) => tx.key.boardingTxid)], true);
    const unclaimedSwaps: CommonSwap[] = unclaimedTxs.map((tx) => {
      const txDetails = txs1[tx.key.boardingTxid];
      const timestamp = tx.createdAt || new Date().getTime();
      const confirmations = txDetails.confirmations ?? 0;
      const claimable = confirmations >= 1; // claimable once the deposit confirms
      return {
        network,
        id: tx.key.boardingTxid,
        status: claimable ? 'claimable' : 'pending',
        amount: tx.amount,
        timestamp,
        direction: 'receive',
        // we only want to show confirmations for 'pending' swaps
        confirmations: !claimable ? confirmations : undefined,
        targetConfirmations: !claimable ? 1 : undefined,
      };
    });
    swaps.push(...unclaimedSwaps);

    // claimed swaps
    const claimedTxs = transactions.filter((tx) => tx.key.boardingTxid && tx.settled);
    const claimedSwaps: CommonSwap[] = claimedTxs.map((tx) => {
      const timestamp = tx.createdAt || new Date().getTime();
      return {
        network,
        id: tx.key.boardingTxid,
        status: 'confirmed',
        timestamp,
        amount: tx.amount,
        direction: 'receive',
      };
    });
    swaps.push(...claimedSwaps);

    return swaps;
  }

  async getSettledBoardingAmount(boardingTxid: string): Promise<{ txid: string; creditAmountSats: number } | null> {
    if (!this._wallet) return null;
    const txs = await this._wallet.getTransactionHistory();
    const tx = txs.find((t) => t.key.boardingTxid === boardingTxid && t.settled);
    if (!tx) return null;
    return { txid: tx.key.arkTxid || tx.key.commitmentTxid, creditAmountSats: tx.amount };
  }

  async claimDepositArk(txid: string): Promise<{ txid: string; creditAmountSats?: number }> {
    if (!this._wallet) throw new Error('Arkade wallet not initialized');

    const boardingUtxos = (await this._wallet.getBoardingUtxos()).filter((utxo) => utxo.txid === txid);
    if (boardingUtxos.length === 0) {
      // the SDK's VtxoManager may have auto-settled the boarding UTXOs first: report that instead of settling an empty set
      const settled = await this.getSettledBoardingAmount(txid);
      if (settled) return settled;
      throw new Error('Boarding deposit is not claimable right now: it may already have been settled automatically, or the indexer has not caught up yet. Try again shortly.');
    }

    const { fees } = await this._wallet.arkProvider.getInfo();
    const resultTxid = await new Ramps(this._wallet).onboard(fees, boardingUtxos);

    // Look up the post-fee credited amount from the resulting VTXO
    // Retry with delay — indexer may not have processed the new VTXO immediately
    let creditAmountSats: number | undefined;
    try {
      for (let i = 0; i < 5; i++) {
        await sleep(2000);
        const txs = await this._wallet.getTransactionHistory();
        const resultTx = txs.find((tx) => tx.key.arkTxid === resultTxid || tx.key.commitmentTxid === resultTxid);
        if (resultTx) {
          creditAmountSats = resultTx.amount;
          break;
        }
      }
    } catch (e) {
      // Non-critical — dedup will still work via receiveTransferId
      /* ignore */
    }

    return { txid: resultTxid, creditAmountSats };
  }

  /** `ArkAddress.decode` is the SDK's address check. */
  static isAddressValid(address: string): boolean {
    try {
      ArkAddress.decode(address);
      return true;
    } catch (error) {
      return false;
    }
  }

  isAddressValid(address: string): boolean {
    return ArkWallet.isAddressValid(address);
  }
}
