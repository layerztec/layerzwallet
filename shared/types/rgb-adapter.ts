export type RgbNetwork = 'mainnet' | 'testnet';

/**
 * Wallet surface that `shared/` consumes. Platform adapters return either the
 * real UTEXOWallet instance (mobile, behind a compat Proxy) or a forwarding
 * shim (extension popup → offscreen document), both of which satisfy this
 * shape.
 *
 * Deliberately NOT derived from SDK types: rgb-sdk-core 1.0.0-beta.5 removed
 * `UTEXOWalletCore` and the two platforms now ship different core versions
 * (mobile beta.5, extension beta.3), so Pick-ing from either package's types
 * breaks the other build. Signatures below mirror the calls shared code
 * actually makes; loosely-typed members are pass-throughs whose shapes shared
 * code treats structurally.
 */
export interface IRgbWalletBase {
  dispose(): Promise<void>;
  getAddress(): Promise<string>;
  getBtcBalance(): Promise<any>;
  listAssets(): Promise<any>;
  getAssetBalance(assetId: string): Promise<any>;
  listUnspents(): Promise<any[]>;
  listTransactions(): Promise<any[]>;
  listTransfers(assetId?: string): Promise<any[]>;
  blindReceive(params: any): Promise<any>;
  witnessReceive(params: any): Promise<any>;
  decodeRGBInvoice(params: { invoice: string }): Promise<any>;
  /** On-chain RGB send against a full `rgb:`/`utxob:` invoice. Mobile maps
   *  this to the SDK's `onchainSend` (beta.25 rename); web still calls `send`. */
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
   * `serverVersion`: the version of the cloud copy, `null` when there is none.
   * `knownVersion`: the version this install last uploaded or restored, `null`
   * when it did neither; left out by an adapter that cannot tell.
   */
  vssBackupInfo(): Promise<{ backupExists: boolean; serverVersion?: number | null; knownVersion?: number | null; [key: string]: any }>;
  /**
   * Makes an asset known to the wallet from its contract file (base64), so a
   * request can name it before any of it arrived. The contract must be
   * unknown to the wallet.
   */
  importContract?(contractBase64: string): Promise<void>;
  configureVssBackup(config?: any): Promise<void>;
  disableVssAutoBackup(): Promise<void>;
  getDefaultVssConfig(): Promise<any>;
  /** Set by the adapter when this open pulled the wallet's state from the cloud copy just now. */
  restoredFromCloud?: boolean;
}

export type IRgbWallet = IRgbWalletBase;

export interface IRgbAdapterCreateParams {
  mnemonic: string;
  network: RgbNetwork;
  /** Cloud-backup server override. Without it the adapter decides: mobile has
   *  no VSS at all on the L1 engine, the extension keeps it off (see its adapter). */
  vssServerUrl?: string;
}

/**
 * Platform adapter: the shared RgbWallet talks to the SDK through this factory.
 * Mobile uses `@utexo/rgb-sdk-rn`, extension uses `@utexo/rgb-sdk-web` (hosted
 * in an offscreen document). Adapters are installed on globalThis at startup.
 */
export interface IRgbAdapter {
  /**
   * Create or reopen a wallet. On mobile the wallet lives on the filesystem; on
   * the extension it lives in IndexedDB inside the offscreen document.
   */
  createWallet(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;

  /**
   * Restore wallet state from VSS cloud backup, then return an initialised wallet.
   * Idempotent: if VSS has no backup for this mnemonic yet, the returned wallet
   * is a fresh instance (same state as createWallet would produce).
   */
  restoreFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;

  /**
   * Replace this install's RGB state with the cloud copy and return the
   * wallet opened on it. The caller disposes its open wallet first; handles
   * to that one are dead afterwards. Rejects with no wallet left open.
   */
  replaceFromVss(params: IRgbAdapterCreateParams): Promise<IRgbWallet>;
}
