export type RgbNetwork = 'mainnet' | 'testnet';

/**
 * Wallet surface that `shared/` consumes; both platform adapters satisfy it. Deliberately NOT derived from SDK
 * types: when the two platforms ship different core versions, Pick-ing from either package's types breaks the
 * other build. Signatures mirror the calls shared code actually makes; loosely-typed members are pass-throughs.
 */
export interface IRgbWallet {
  dispose(): Promise<void>;
  getAddress(): Promise<string>;
  /** `id`: the engine's own name for the wallet, the same in every session and another one for every seed. */
  getWalletIdentity(): Promise<{ id: string }>;
  getBtcBalance(): Promise<any>;
  listAssets(): Promise<any>;
  getAssetBalance(assetId: string): Promise<any>;
  listUnspents(): Promise<any[]>;
  /** `skipSync`: the list as the last sync left it, with no request to the indexer. */
  listTransactions(options?: { skipSync?: boolean }): Promise<any[]>;
  listTransfers(assetId?: string): Promise<any[]>;
  blindReceive(params: any): Promise<any>;
  witnessReceive(params: any): Promise<any>;
  decodeRGBInvoice(params: { invoice: string }): Promise<any>;
  /** On-chain RGB send against a full `rgb:`/`utxob:` invoice (the SDK's `onchainSend`). */
  send(params: { invoice: string; assetId?: string; amount?: number; feeRate?: number; witnessData?: { amountSat: number; blinding?: number } }): Promise<{ txid: string }>;
  sendBtc(params: any): Promise<string>;
  createUtxos(params: { upTo?: boolean; num?: number; size?: number; feeRate?: number }): Promise<number>;
  /** Bare sat/vB number or `{ <blocks>: rate }` map depending on platform/indexer. */
  estimateFeeRate(blocks: number): Promise<number | Record<number, number>>;
  issueAssetNia(params: any): Promise<any>;
  /** Refreshes pending transfers. The answer names the ones that moved to another state (keys are transfer ids). */
  refresh(): Promise<{ transfers?: Record<string, { updatedStatus?: string | null } | null> } | null | undefined>;
  /** `refresh()` without the answer. */
  refreshWallet(): Promise<void>;
  syncWallet(): Promise<void>;
  failTransfers(params: any): Promise<boolean>;
  vssBackup(): Promise<number>;
  /**
   * `serverVersion`: the version of the cloud copy, `null` when there is none. `knownVersion`: the version this
   * install last uploaded or restored, `null` when it did neither; left out by an adapter that cannot tell.
   */
  vssBackupInfo(): Promise<{ backupExists: boolean; serverVersion?: number | null; knownVersion?: number | null; [key: string]: any }>;
  /** Makes an asset known from its contract file (base64), so a request can name it before any of it arrived. The contract must be unknown to the wallet. */
  importContract?(contractBase64: string): Promise<void>;
  configureVssBackup(config?: any): Promise<void>;
  disableVssAutoBackup(): Promise<void>;
  getDefaultVssConfig(): Promise<any>;
  /** Set by the adapter when this open pulled the wallet's state from the cloud copy just now. */
  restoredFromCloud?: boolean;
}

export interface IRgbAdapterCreateParams {
  mnemonic: string;
  network: RgbNetwork;
}

/**
 * Platform adapter: the shared RgbWallet talks to the SDK through this factory. Mobile uses `@utexo/rgb-sdk-rn`,
 * the extension `@utexo/rgb-sdk-web`. Adapters are installed on globalThis at startup.
 */
export interface IRgbAdapter {
  /** Create or reopen a wallet. On mobile the wallet lives on the filesystem, in the extension in IndexedDB. */
  createWallet(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;

  /**
   * Open the wallet, pulling the cloud copy in when this install has no local RGB state yet. A wallet that already
   * has local data is returned as is: the engine refuses to overwrite it, and local state is the newer one.
   * When there is nothing to restore this throws a "backup not found" error rather than returning the empty wallet:
   * `RgbWallet.init()` then decides between "first creation" and "the backup vanished".
   * Without a VSS server there is nothing to restore from: same as `createWallet`.
   */
  restoreFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;

  /**
   * Replace this install's RGB state with the cloud copy and return the wallet opened on it. The caller disposes
   * its open wallet first; handles to that one are dead afterwards. Rejects with no wallet left open.
   */
  replaceFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;
}
