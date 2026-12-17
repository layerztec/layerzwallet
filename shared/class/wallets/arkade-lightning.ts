import { isSwapError, type DiscoveryConfig, type Market, type Outcome, type SwapClient } from '@arkade-os/swap';
import bolt11 from 'bolt11';

type LocalCardInput = NonNullable<DiscoveryConfig['localCards']>[number];

/**
 * Temporary pin of one specific solver: Arkade's mainnet beta-solver. The swap client merges this card with the registry.
 * Deleting it requires installing `@arkade-os/solver-discovery` (https://www.npmjs.com/package/@arkade-os/solver-discovery) and taking solvers from the registry instead.
 * The signature covers every field, so edit nothing in the object.
 */
const ARKADE_LIGHTNING_SOLVER_CARD = {
  version: 0,
  name: 'beta-solver',
  discovery_pubkey: '66422c952f8dcb96e4d0c3f049cd1e265b8461b916d9913c65c2494b64b4e3ce',
  transports: {
    nostr: {
      relays: ['wss://nostr.arkade.sh'],
    },
  },
  markets: [
    {
      base_asset: { id: 'arkade:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      quote_asset: { id: 'bolt11:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      fee_bps: 35,
      min_base_amount: '335',
      max_base_amount: '400000',
      min_quote_amount: '335',
      max_quote_amount: '400000',
    },
    {
      base_asset: { id: 'arkade:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      quote_asset: { id: 'bitcoin:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      fee_bps: 40,
      fee_flat: '3000',
      min_base_amount: '0',
      max_base_amount: '0',
      min_quote_amount: '10000',
      max_quote_amount: '500000',
    },
  ],
  sig: 'c12c6b198c5445ab9205a1e5369058c381cc6e945045715ad39beb73c500b2f2b92b5750c7331958fc49683c81a66e95bdf9eda3b27605907b2e9acf658c5ab7',
} as const;

const BOLT11_MAINNET = 'bolt11:bitcoin/slip44:0';

const lightningMarket = ARKADE_LIGHTNING_SOLVER_CARD.markets.find((market) => market.quote_asset.id === BOLT11_MAINNET);
if (!lightningMarket) throw new Error('pinned solver card has no lightning market');

/** The invoice amounts the pinned card pays: the `bolt11` (quote) leg's bounds. */
export const ARKADE_LIGHTNING_SEND_LIMITS = Object.freeze({
  minSat: Number(lightningMarket.min_quote_amount),
  maxSat: Number(lightningMarket.max_quote_amount),
});

export const ARKADE_LIGHTNING_LOCAL_CARDS: LocalCardInput[] = [{ card: ARKADE_LIGHTNING_SOLVER_CARD, network: 'bitcoin' }];

// ---------------------------------------------------------------------------
// Lightning send (BOLT11) through the swap client
// ---------------------------------------------------------------------------

/** The bitcoin networks a Layerz Arkade wallet runs on, as `@arkade-os/swap` names them. */
export type ArkadeLightningNetwork = 'bitcoin' | 'mutinynet';

/** The least validity a quote needs at the tap: `accept()` uses its expiry as the send's deadline, and a send takes up to ~13 s. */
export const QUOTE_PAY_MARGIN_S = 60;

export const LIGHTNING_QUOTE_EXPIRED_MESSAGE = 'This quote has expired. Get a new one to see the current fee.';

/**
 * A refusal the user can't fix by trying again: an invalid or already paid invoice, an amount
 * outside the limits, a fee above the maximum. The send screens show no retry for it; any other
 * error from a quote (solver timeout, Nostr unreachable) gets one.
 */
export class LightningRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LightningRefusal';
  }
}

/** The quote has expired, or has too little time left to pay: quote again. */
export class LightningQuoteExpiredError extends Error {
  constructor() {
    super(LIGHTNING_QUOTE_EXPIRED_MESSAGE);
    this.name = 'LightningQuoteExpiredError';
  }
}

/** A quoted Lightning send, as plain data for the screens. Amounts are sats; `expiresAt` is Unix seconds. */
export type LightningSendQuote = { quoteId: string; amountSat: number; feeSat: number; totalSat: number; expiresAt: number };

export const LIGHTNING_SEND_UNAVAILABLE_MESSAGE = 'Lightning payments on Arkade are unavailable right now. Try again later.';
export const PAYMENT_IN_PROGRESS_MESSAGE = 'Payment is in progress. It completes, or refunds automatically, while the wallet is open.';

/** `bolt11` ships no signet network; mutinynet invoices are signet's `lntbs`. */
const SIGNET_INVOICE_NETWORK = { bech32: 'tbs', pubKeyHash: 0x6f, scriptHash: 0xc4, validWitnessVersions: [0, 1] };

const INVOICE_NETWORKS: Record<ArkadeLightningNetwork, { prefix: string; label: string; decodeAs?: typeof SIGNET_INVOICE_NETWORK }> = {
  bitcoin: { prefix: 'bc', label: 'Bitcoin mainnet' },
  mutinynet: { prefix: 'tbs', label: 'Mutinynet', decodeAs: SIGNET_INVOICE_NETWORK },
};

/** Longest first, so `lnbcrt` is not read as `lnbc` and `lntbs` not as `lntb`. */
const INVOICE_PREFIX = /^ln(bcrt|tbs|tb|bc|sb)\d*[munp]?1/;

/** `invoice` is lowercase, without a `lightning:` prefix; `expiresAt` is Unix seconds. */
export type CheckedInvoice = { invoice: string; sats: number; paymentHash: string; expiresAt: number };

/**
 * The refusals that need no solver: a payable, unexpired, amount-bearing BOLT11 for this
 * wallet's network. Throws an `Error` whose message the send screens show as is.
 */
export function checkInvoice(raw: string, network: ArkadeLightningNetwork, nowSeconds: number = Math.floor(Date.now() / 1000)): CheckedInvoice {
  const invoice = raw
    .trim()
    .replace(/^lightning:/i, '')
    .toLowerCase();
  const prefix = INVOICE_PREFIX.exec(invoice)?.[1];
  if (prefix === undefined) throw new LightningRefusal('This is not a valid Lightning invoice');
  const expected = INVOICE_NETWORKS[network];
  if (prefix !== expected.prefix) throw new LightningRefusal(`This invoice is for another network. Expected a ${expected.label} invoice.`);

  let decoded: bolt11.PaymentRequestObject & { tagsObject: bolt11.TagsObject };
  try {
    decoded = bolt11.decode(invoice, expected.decodeAs);
  } catch {
    throw new LightningRefusal('This is not a valid Lightning invoice');
  }

  const msat = decoded.millisatoshis ? Number(decoded.millisatoshis) : 0;
  if (!Number.isFinite(msat) || msat <= 0) throw new LightningRefusal("Can't pay an invoice without an amount");
  const paymentHash = decoded.tagsObject.payment_hash;
  if (typeof paymentHash !== 'string' || !/^[0-9a-f]{64}$/.test(paymentHash)) throw new LightningRefusal('This invoice has no payment hash');
  const expiresAt = decoded.timeExpireDate ?? (decoded.timestamp ?? 0) + 3600;
  if (expiresAt <= nowSeconds) throw new LightningRefusal('This invoice has expired');

  return { invoice, sats: Math.ceil(msat / 1000), paymentHash, expiresAt };
}

/** The fee ceiling for `maxFeePercentage` of the amount: rounded up, at least 1 sat. */
export const maxFeeSats = (sats: number, maxFeePercentage: number): bigint => BigInt(Math.max(1, Math.ceil((sats * maxFeePercentage) / 100)));

/** The send outcomes that are failures. */
const SEND_FAILED_OUTCOMES: ReadonlySet<Outcome> = new Set(['refunding', 'refunded', 'cancelled', 'lapsed', 'failed', 'needs_recovery']);
/** Outcomes after which a swap pays nothing more without having paid the invoice: it may be paid again. */
const ENDED_UNPAID_OUTCOMES: ReadonlySet<Outcome> = new Set(['claimed', 'filled', ...SEND_FAILED_OUTCOMES]);

/** One of our swaps for this invoice that rules out paying it again. */
export type BlockingInvoiceSwap = { swapId: string; paid: boolean };

/**
 * A swap that rules out paying this invoice again, matched by payment hash or BOLT11:
 * - one that paid it (`paid: true`). A BOLT11 is paid once, so the solver can't claim a second
 *   lockup and its sats would sit there until the refund. Every quote gets a fresh id, so
 *   swap's own idempotency doesn't catch this;
 * - otherwise one still paying it (`paid: false`): quoting again would fund a second lockup.
 * A swap that ended without paying (refunded, failed, …) doesn't block a retry.
 * `client.swaps()` lists every swap this client wrote; the v2 records are never pruned.
 */
export async function blockingSwapForInvoice(client: Pick<SwapClient, 'swaps'>, invoice: CheckedInvoice): Promise<BlockingInvoiceSwap | undefined> {
  let live: BlockingInvoiceSwap | undefined;
  for (const swap of await client.swaps()) {
    const take = swap.route?.take?.instrument;
    if (take?.kind !== 'invoice') continue;
    if (take.paymentHash?.toLowerCase() !== invoice.paymentHash && take.bolt11?.toLowerCase() !== invoice.invoice) continue;
    if (swap.outcome === 'paid') return { swapId: swap.id, paid: true };
    if (!ENDED_UNPAID_OUTCOMES.has(swap.outcome)) live ??= { swapId: swap.id, paid: false };
  }
  return live;
}

/**
 * The outcomes at which a send is committed: `accept()` returns a swap in `funding` once the Arkade
 * operator has taken our transaction and the sats have left the wallet; `funded` and `paid` come later.
 */
const SEND_COMMITTED_OUTCOMES: ReadonlySet<Outcome> = new Set(['funding', 'funded', 'paid']);

/**
 * What the swap `accept()` returned says about the send: nothing to throw once it is committed,
 * the failure message when it ended badly, and "in progress" for what has no funding yet
 * (`accepted`). Waits for nothing: the solver's claim, or a refund, comes later through the swap
 * client, which outlives the send screen.
 */
export function assertSendCommitted(swap: { id: string; outcome: Outcome }): void {
  if (SEND_COMMITTED_OUTCOMES.has(swap.outcome)) return;
  if (SEND_FAILED_OUTCOMES.has(swap.outcome)) throw new Error(sendFailureMessage(swap.outcome, swap.id));
  throw new Error(PAYMENT_IN_PROGRESS_MESSAGE);
}

const NOT_RECOVERED_YET = "Your funds aren't lost: your wallet's key can still recover them, but the wallet doesn't do it automatically yet. Keep this payment ID.";

/**
 * BlueWallet's per-outcome wording, minus its pointers to a recovery screen Layerz doesn't have.
 * Nothing recovers a `failed` or `needs_recovery` send yet (swap never retries either, and Layerz
 * calls neither `client.recover()` nor `recoverVtxos()`), so these messages promise no retry.
 */
export function sendFailureMessage(outcome: Outcome, swapId: string): string {
  switch (outcome) {
    case 'failed':
      return `Lightning payment failed (${swapId}). ${NOT_RECOVERED_YET}`;
    case 'refunded':
    case 'cancelled':
      return 'Lightning payment was refunded.';
    case 'lapsed':
      return 'Lightning payment expired before it could be claimed.';
    case 'needs_recovery':
      return `Lightning payment needs recovery (${swapId}). ${NOT_RECOVERED_YET}`;
    case 'refunding':
      return 'Lightning payment is being refunded. Your funds are on their way back.';
    default:
      return `Lightning payment did not settle (outcome: ${outcome}).`;
  }
}

/**
 * An error from `accept()` that means "this quote is no good any more, get a new one": `QuoteExpired`
 * when the phone's clock and the solver's disagree, and the SDK's `SendDeadlineExceededError` when
 * `wallet.send` ran past the quote's expiry (the swap library then records that nothing was sent).
 * The second is matched by name: an `instanceof` check can fail across package bundles.
 */
export const isQuoteExpiryError = (error: unknown): boolean => isSwapError(error, 'QuoteExpired') || (error instanceof Error && error.name === 'SendDeadlineExceededError');

export const feeAboveMaximumMessage = (maxFee: bigint) => `The fee for this payment is above your maximum of ${maxFee} sat`;

/** A clearer message for the swap client's refusals before anything is funded; others pass through. */
export function payRefusal(error: unknown, context: { sats: number; maxFee: bigint; limits: { minSat: number; maxSat: number } }): unknown {
  if (isSwapError(error, 'MaxFeeExceeded')) return new LightningRefusal(feeAboveMaximumMessage(context.maxFee));
  if (isSwapError(error, 'InsufficientFunds')) return new LightningRefusal('Not enough balance to pay this invoice and its fee');
  if (isSwapError(error, 'UnsupportedRoute')) {
    if (context.sats < context.limits.minSat) return new LightningRefusal(`Minimum you can send is ${context.limits.minSat} sat`);
    if (context.sats > context.limits.maxSat) return new LightningRefusal(`Maximum you can send is ${context.limits.maxSat} sat`);
  }
  return error;
}

/**
 * The invoice amounts the swap client's markets pay over Lightning: the union of every `bolt11`
 * leg's bounds. `undefined` when no market announces any.
 */
export function bolt11SendLimits(markets: readonly Market[]): { minSat: number; maxSat: number } | undefined {
  let minSat: bigint | undefined;
  let maxSat: bigint | undefined;
  for (const market of markets) {
    for (const leg of market.legs) {
      if (!leg.asset?.startsWith('bolt11:') || !leg.limits) continue;
      if (minSat === undefined || leg.limits.min < minSat) minSat = leg.limits.min;
      if (maxSat === undefined || leg.limits.max > maxSat) maxSat = leg.limits.max;
    }
  }
  return minSat === undefined || maxSat === undefined ? undefined : { minSat: Number(minSat), maxSat: Number(maxSat) };
}
