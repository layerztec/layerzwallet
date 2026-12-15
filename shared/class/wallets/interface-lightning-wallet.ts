import { NETWORK_ARK, NETWORK_ARK_MUTINYNET } from '../../types/networks';
import type { LightningSendQuote } from './arkade-lightning';

export interface Limits {
  minSat: number;
  maxSat: number;
  maxZeroConfSat: number;
}

export interface createLightningInvoiceResponse {
  invoice: string;
  serviceFeeSat: number;
}

export interface LightningPaymentLimitsResponse {
  send: Limits;
  receive: Limits;
}

/**
 * represents trait of a wallet: that wallet can pay and receive lightning
 */
export interface InterfaceLightningWallet {
  payLightningInvoice(invoice: string, maxFeePercentage?: number): Promise<boolean>;

  createLightningInvoice(amountSats: number, memo: string): Promise<createLightningInvoiceResponse>;

  isInvoicePaid(invoice: string): Promise<boolean>;

  /**
   * Checks whether an invoice that this wallet issued has been paid, looking it up by the BOLT11
   * payment hash (aka preimage hash, i.e. `sha256(preimage)`, hex-encoded).
   *
   * The argument is intentionally hash-only so callers do not have to retain the full BOLT11
   * string after creating the invoice.
   */
  isInvoicePaidByHash(preimageHash: string): Promise<boolean>;

  fetchLightningLimits(): Promise<LightningPaymentLimitsResponse>;

  allowLightning(): boolean;
}

/**
 * A wallet that quotes a Lightning send before the user commits: the real fee up front, then
 * `payLightningQuote` pays that exact quote. Arkade wallets only (see `lightningQuoteWallet`).
 */
export interface InterfaceLightningQuoteWallet {
  quoteLightningInvoice(invoice: string, maxFeePercentage?: number): Promise<LightningSendQuote>;
  payLightningQuote(quoteId: string): Promise<boolean>;
}

/** Whether sends on `network` are quoted before the tap: the Arkade networks. Spark keeps its estimate. */
export const quotesLightningSends = (network: string | undefined): boolean => network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET;

/**
 * The wallet as a quoting wallet, when `network` is an Arkade one; `undefined` otherwise (Spark
 * keeps its fee estimate and `payLightningInvoice`). Decided by network, not by class:
 * `SparkWallet` and `StacksWallet` extend `ArkWallet` and inherit the quote methods.
 */
export function lightningQuoteWallet(network: string | undefined, wallet: unknown): (InterfaceLightningWallet & InterfaceLightningQuoteWallet) | undefined {
  if (!quotesLightningSends(network)) return undefined;
  if (!walletSupportsLightning(wallet)) return undefined;
  const candidate = wallet as unknown as Partial<InterfaceLightningQuoteWallet>;
  return typeof candidate.quoteLightningInvoice === 'function' && typeof candidate.payLightningQuote === 'function' ? (wallet as InterfaceLightningWallet & InterfaceLightningQuoteWallet) : undefined;
}

const REQUIRED_METHODS = ['payLightningInvoice', 'createLightningInvoice', 'isInvoicePaid', 'isInvoicePaidByHash', 'fetchLightningLimits', 'allowLightning'] as const satisfies ReadonlyArray<
  keyof InterfaceLightningWallet
>;

/**
 * type guard
 */
export function walletSupportsLightning(obj: unknown): obj is InterfaceLightningWallet {
  if (typeof obj !== 'object' || obj === null) {
    return false;
  }

  // Check all required methods exist and are functions
  return REQUIRED_METHODS.every((method) => method in obj && typeof (obj as any)[method] === 'function');
}
