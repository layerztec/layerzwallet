import { isSwapError, type DiscoveryConfig, type Market, type Outcome, type SwapClient } from '@arkade-os/swap';
import bolt11 from 'bolt11';
import { createLnurlClient, LnurlTimeoutError, type Bolt11Result, type LnurlClient, type PayRequest } from '@arkade-os/lnurl-client';
import { arkadeLnurl, lnurlRailLimits, type ArkadeSigner, type Receiver } from '@arkade-os/lnurl-client/arkade';
import type { IssuedInvoice } from './arkade-repositories';

type LocalCardInput = NonNullable<DiscoveryConfig['localCards']>[number];

/**
 * Temporary pin of Arkade's mainnet beta-solver, merged with the registry by the swap client.
 * Deleting it requires `@arkade-os/solver-discovery` and taking solvers from the registry. The signature covers every field: edit nothing.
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

export const ARKADE_LIGHTNING_SEND_LIMITS = Object.freeze({
  minSat: Number(lightningMarket.min_quote_amount),
  maxSat: Number(lightningMarket.max_quote_amount),
});

export const ARKADE_LIGHTNING_LOCAL_CARDS: LocalCardInput[] = [{ card: ARKADE_LIGHTNING_SOLVER_CARD, network: 'bitcoin' }];

// ---------------------------------------------------------------------------
// Lightning send (BOLT11) through the swap client
// ---------------------------------------------------------------------------

export type ArkadeLightningNetwork = 'bitcoin' | 'mutinynet';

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

/** The refusals that need no solver: a payable, unexpired, amount-bearing BOLT11 for this network. Messages are shown to the user as is. */
export function checkInvoice(raw: string, network: ArkadeLightningNetwork, nowSeconds: number = Math.floor(Date.now() / 1000)): CheckedInvoice {
  const invoice = raw
    .trim()
    .replace(/^lightning:/i, '')
    .toLowerCase();
  const prefix = INVOICE_PREFIX.exec(invoice)?.[1];
  if (prefix === undefined) throw new Error('This is not a valid Lightning invoice');
  const expected = INVOICE_NETWORKS[network];
  if (prefix !== expected.prefix) throw new Error(`This invoice is for another network. Expected a ${expected.label} invoice.`);

  let decoded: bolt11.PaymentRequestObject & { tagsObject: bolt11.TagsObject };
  try {
    decoded = bolt11.decode(invoice, expected.decodeAs);
  } catch {
    throw new Error('This is not a valid Lightning invoice');
  }

  const msat = decoded.millisatoshis ? Number(decoded.millisatoshis) : 0;
  if (!Number.isFinite(msat) || msat <= 0) throw new Error("Can't pay an invoice without an amount");
  const paymentHash = decoded.tagsObject.payment_hash;
  if (typeof paymentHash !== 'string' || !/^[0-9a-f]{64}$/.test(paymentHash)) throw new Error('This invoice has no payment hash');
  const expiresAt = decoded.timeExpireDate ?? (decoded.timestamp ?? 0) + 3600;
  if (expiresAt <= nowSeconds) throw new Error('This invoice has expired');

  return { invoice, sats: Math.ceil(msat / 1000), paymentHash, expiresAt };
}

export const maxFeeSats = (sats: number, maxFeePercentage: number): bigint => BigInt(Math.max(1, Math.ceil((sats * maxFeePercentage) / 100)));

/** The send outcomes that are failures. */
const SEND_FAILED_OUTCOMES: ReadonlySet<Outcome> = new Set(['refunding', 'refunded', 'cancelled', 'lapsed', 'failed', 'needs_recovery']);
/** Outcomes after which a swap pays nothing more without having paid the invoice: it may be paid again. */
const ENDED_UNPAID_OUTCOMES: ReadonlySet<Outcome> = new Set(['claimed', 'filled', ...SEND_FAILED_OUTCOMES]);

/** One of our swaps for this invoice that rules out paying it again. */
export type BlockingInvoiceSwap = { swapId: string; paid: boolean };

/**
 * A swap that rules out paying this invoice again, matched by payment hash or BOLT11: one that paid it
 * (`paid: true`; a second lockup could never be claimed) or one still paying it (`paid: false`).
 * Every quote gets a fresh id, so swap's own idempotency doesn't catch this. One that ended unpaid doesn't block.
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

/** The outcomes at which a send is committed: `pay()` returns `funding` once the operator took our transaction; `funded` and `paid` come later. */
const SEND_COMMITTED_OUTCOMES: ReadonlySet<Outcome> = new Set(['funding', 'funded', 'paid']);

/** Throws unless the swap is committed: the failure message when it ended badly, "in progress" when it has no funding yet. Waits for nothing. */
export function assertSendCommitted(swap: { id: string; outcome: Outcome }): void {
  if (SEND_COMMITTED_OUTCOMES.has(swap.outcome)) return;
  if (SEND_FAILED_OUTCOMES.has(swap.outcome)) throw new Error(sendFailureMessage(swap.outcome, swap.id));
  throw new Error(PAYMENT_IN_PROGRESS_MESSAGE);
}

const NOT_RECOVERED_YET = "Your funds aren't lost: your wallet's key can still recover them, but the wallet doesn't do it automatically yet. Keep this payment ID.";

/** BlueWallet's per-outcome wording. Nothing recovers a `failed` or `needs_recovery` send yet (step 6), so these promise no retry. */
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

/** A clearer message for the swap client's refusals before anything is funded; others pass through. */
export function payRefusal(error: unknown, context: { sats: number; maxFee: bigint; limits: { minSat: number; maxSat: number } }): unknown {
  if (isSwapError(error, 'MaxFeeExceeded')) return new Error(`The fee for this payment is above your maximum of ${context.maxFee} sat`);
  if (isSwapError(error, 'InsufficientFunds')) return new Error('Not enough balance to pay this invoice and its fee');
  if (isSwapError(error, 'UnsupportedRoute')) {
    if (context.sats < context.limits.minSat) return new Error(`Minimum you can send is ${context.limits.minSat} sat`);
    if (context.sats > context.limits.maxSat) return new Error(`Maximum you can send is ${context.limits.maxSat} sat`);
  }
  return error;
}

/** The invoice amounts the markets pay over Lightning: the union of every `bolt11` leg's bounds, or `undefined`. */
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

// ---------------------------------------------------------------------------
// Lightning receive (LNURL) helpers
// ---------------------------------------------------------------------------

export const LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE = 'Lightning receive is unavailable right now';

export const LNURL_READ_TIMEOUT_MS = 10_000;

export const LNURL_INVOICE_TIMEOUT_MS = 30_000;

export const LIGHTNING_RECEIVE_TIMEOUT_MESSAGE = 'The Lightning receive server did not answer in time';

export const DEFAULT_RECEIVE_LIMITS = { minSat: 333, maxSat: 100_000_000 } as const;

export type LnurlReceiverSource = { identity: ArkadeSigner; getAddress(): Promise<string> };

export class LnurlReceiverCache {
  private current: Promise<{ arkadeAddress: string; receiver: Receiver }> | undefined;

  constructor(private readonly baseUrl: string) {}

  get(wallet: LnurlReceiverSource): Promise<Receiver> {
    const previous = this.current;
    const next = (async () => {
      const arkadeAddress = await wallet.getAddress();
      const held = await previous?.catch(() => undefined);
      if (held?.arkadeAddress === arkadeAddress) return held;
      const lnurl = arkadeLnurl({ identity: wallet.identity, arkadeAddress, baseUrl: this.baseUrl });
      const receiver = (await lnurl.owned({ refresh: true })) ?? (await lnurl.claim({ nameless: true }));
      return { arkadeAddress, receiver };
    })();
    this.current = next;
    next.catch(() => {
      if (this.current === next) this.current = undefined;
    });
    return next.then(({ receiver }) => receiver);
  }
}

export function lightningReceiveLimits(payRequest: PayRequest): { minSat: number; maxSat: number } | undefined {
  const rail = lnurlRailLimits(payRequest).find((limits) => limits.type === 'lightning');
  if (!rail || !Number.isSafeInteger(rail.min) || !Number.isSafeInteger(rail.max) || rail.min <= 0 || rail.min > rail.max) return undefined;
  return { minSat: rail.min, maxSat: rail.max };
}

export function receiveFeeSat(answer: Pick<Bolt11Result, 'paymentQuote'>, invoiceSat: number): number {
  const receive = answer.paymentQuote?.receive;
  if (!receive || receive.unit !== 'msat' || !/^\d+$/.test(receive.amount)) return 0;
  const creditedSat = Math.floor(Number(receive.amount) / 1000);
  if (!Number.isSafeInteger(creditedSat) || creditedSat > invoiceSat) return 0;
  return invoiceSat - creditedSat;
}

export async function requestLnurlInvoice(
  payRequest: PayRequest,
  amountSat: number,
  network: ArkadeLightningNetwork,
  client: Pick<LnurlClient, 'requestInvoice'> = createLnurlClient(),
  now: number = Date.now()
): Promise<{ invoice: string; serviceFeeSat: number; issued: IssuedInvoice }> {
  const options = payRequest.paymentOptions;
  const option = options?.find((candidate) => candidate.type === 'lightning' && candidate.available !== false);
  if (options && !option) throw new Error(LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE);

  const answer = await client.requestInvoice(payRequest, { amountSat, ...(option ? { paymentOption: option.id } : {}) });
  if (answer.kind !== 'bolt11') throw new Error('The Lightning receive server did not return a Lightning invoice');
  if (!answer.verify) throw new Error('The Lightning receive server returned an invoice it cannot track');

  let checked: ReturnType<typeof checkInvoice>;
  try {
    checked = checkInvoice(answer.pr, network, Math.floor(now / 1000));
  } catch (error) {
    throw new Error(`The Lightning receive server returned an unusable invoice: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (checked.sats !== amountSat) throw new Error(`The Lightning receive server returned an invoice for ${checked.sats} sat instead of ${amountSat} sat`);

  return {
    invoice: answer.pr,
    serviceFeeSat: receiveFeeSat(answer, checked.sats),
    issued: {
      paymentHash: checked.paymentHash,
      bolt11: checked.invoice,
      verify: answer.verify,
      amountSat: checked.sats,
      createdAt: now,
      expiresAt: checked.expiresAt * 1000,
    },
  };
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}

export function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

export async function lookUpSettlement(
  invoice: Pick<IssuedInvoice, 'verify' | 'bolt11'>,
  client: Pick<LnurlClient, 'pollVerify'> = createLnurlClient(),
  timeoutMs: number = LNURL_READ_TIMEOUT_MS
): Promise<{ preimage?: string } | undefined> {
  try {
    const status = await withTimeout(client.pollVerify(invoice.verify, { timeoutMs: 0, expect: { pr: invoice.bolt11 } }), timeoutMs);
    if (!status?.settled) return undefined;
    return status.kind === 'bolt11' && status.preimage ? { preimage: status.preimage } : {};
  } catch (error) {
    if (!(error instanceof LnurlTimeoutError)) console.log('ARKADE lnurl verify error:', error);
    return undefined;
  }
}
