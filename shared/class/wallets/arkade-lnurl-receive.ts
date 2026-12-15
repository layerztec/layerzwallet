import { createLnurlClient, LnurlTimeoutError, type Bolt11Result, type LnurlClient, type PayRequest } from '@arkade-os/lnurl-client';
import { arkadeLnurl, lnurlRailLimits, type ArkadeSigner, type Receiver } from '@arkade-os/lnurl-client/arkade';

import { checkInvoice, type ArkadeLightningNetwork } from './arkade-lightning';
import { ArkadeStorageReadError, NamespacedStorage } from './arkade-namespaced-storage';

/**
 * Lightning receive on Arkade through an Arkade LNURL server (migration step 3). The server mints
 * the BOLT11 and its solver pays into a covenant bound to the wallet's Arkade address, so the funds
 * land as plain virtual outputs even while the app is closed. No swap of ours runs and nothing is claimed.
 */

export const LIGHTNING_RECEIVE_UNAVAILABLE_MESSAGE = 'Lightning receive is unavailable right now';

/** How long a limits read or a paid check waits on the LNURL server. */
export const LNURL_READ_TIMEOUT_MS = 10_000;

/**
 * How long creating an invoice waits on the LNURL server: the receiver claim, `payRequest()` and
 * `requestInvoice` together. More than a read's: the first claim on Hermes signs twice and makes
 * several round trips.
 */
export const LNURL_INVOICE_TIMEOUT_MS = 30_000;

export const LIGHTNING_RECEIVE_TIMEOUT_MESSAGE = 'The Lightning receive server did not answer in time';

/**
 * How long an issued invoice's row is kept after it expires. MCP `is_invoice_paid` asks by payment
 * hash after the fact, and a payment that arrived while nothing was polling can only be marked
 * paid by a later check. A row is about 600 bytes, so a week of them is negligible.
 */
export const ISSUED_INVOICE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** What the receive screens show when the server's limits can't be read. */
export const DEFAULT_RECEIVE_LIMITS = { minSat: 333, maxSat: 100_000_000 } as const;

/**
 * Issued invoices, in the wallet's `ark-sdk-v2:<network>:account_N` namespace. Not under `swaps:`
 * (the Boltz rows stay untouched until step 6, decision 3) and not under `swap-client:`.
 */
export const LNURL_INVOICES_KEY = 'lnurl:v1:invoices';

/** An invoice the LNURL server minted for this wallet. Times are Unix milliseconds. */
export type IssuedInvoice = {
  paymentHash: string;
  /** Lowercase, as `checkInvoice` normalises it. */
  bolt11: string;
  verify: string;
  amountSat: number;
  createdAt: number;
  expiresAt: number;
  paid?: boolean;
  preimage?: string;
};

const isIssuedInvoice = (value: unknown): value is IssuedInvoice => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.paymentHash === 'string' &&
    typeof row.bolt11 === 'string' &&
    typeof row.verify === 'string' &&
    typeof row.amountSat === 'number' &&
    typeof row.createdAt === 'number' &&
    typeof row.expiresAt === 'number'
  );
};

/**
 * The issued-invoice store: one JSON array under {@link LNURL_INVOICES_KEY}.
 *
 * - Every write goes through one queue, as the other Arkade repositories do.
 * - A blob that exists but can't be read throws `ArkadeStorageReadError` and is never overwritten.
 *   A single malformed row is skipped and logged.
 * - Each save drops the rows that expired more than {@link ISSUED_INVOICE_RETENTION_MS} ago, paid
 *   or not. Until then a row answers the MCP paid check by hash, and a payment that arrived while
 *   nothing was polling can still be marked paid.
 *
 * The queue serialises writes within one JS context only. Two extension popups (one opened for a
 * dApp) can both write here; that's the same cross-context follow-up as the swap repository's.
 */
export class LnurlInvoiceStore {
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: NamespacedStorage,
    private readonly now: () => number = () => Date.now()
  ) {}

  async get(paymentHash: string): Promise<IssuedInvoice | undefined> {
    const hash = paymentHash.toLowerCase();
    return (await this.read()).find((row) => row.paymentHash === hash);
  }

  async findByBolt11(bolt11: string): Promise<IssuedInvoice | undefined> {
    const invoice = normalizeBolt11(bolt11);
    return (await this.read()).find((row) => row.bolt11 === invoice);
  }

  /** A strict read, so an unreadable blob is found before the server mints an invoice. */
  async assertReadable(): Promise<void> {
    await this.read();
  }

  /** Upserts by payment hash, in place. */
  async save(invoice: IssuedInvoice): Promise<void> {
    await this.mutate(async () => {
      const rows = await this.read();
      const index = rows.findIndex((row) => row.paymentHash === invoice.paymentHash);
      await this.write(index === -1 ? [...rows, invoice] : rows.map((row, i) => (i === index ? invoice : row)));
    });
  }

  async markPaid(paymentHash: string, preimage?: string): Promise<void> {
    await this.mutate(async () => {
      const rows = await this.read();
      await this.write(rows.map((row) => (row.paymentHash === paymentHash ? { ...row, paid: true, ...(preimage ? { preimage } : {}) } : row)));
    });
  }

  private async read(): Promise<IssuedInvoice[]> {
    const parsed = await this.storage.readJsonStrict(LNURL_INVOICES_KEY);
    if (parsed === undefined || parsed === null) return [];
    if (!Array.isArray(parsed)) throw new ArkadeStorageReadError(LNURL_INVOICES_KEY, new Error('not an array'));
    return parsed.filter((row): row is IssuedInvoice => {
      if (isIssuedInvoice(row)) return true;
      console.log('ARKADE lnurl: skipping a malformed issued invoice', row);
      return false;
    });
  }

  private async write(rows: IssuedInvoice[]): Promise<void> {
    const now = this.now();
    await this.storage.writeJson(
      LNURL_INVOICES_KEY,
      rows.filter((row) => row.expiresAt + ISSUED_INVOICE_RETENTION_MS > now)
    );
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation);
    this.mutationQueue = run.catch(() => undefined);
    return run;
  }
}

export const normalizeBolt11 = (bolt11: string): string =>
  bolt11
    .trim()
    .replace(/^lightning:/i, '')
    .toLowerCase();

/** What the receiver needs from the SDK wallet: its signer and its Arkade address. */
export type LnurlReceiverSource = { identity: ArkadeSigner; getAddress(): Promise<string> };

/**
 * This wallet's receiver on one LNURL server, created on first use and memoised.
 *
 * - The receiver the key already owns is adopted (`owned({ refresh: true })`, which re-binds it if
 *   the Arkade address moved), else a nameless one is claimed. Never `upgrade()`: naming publicly
 *   links the LNURL to the name.
 * - No boarding address: there's no onchain rail on an LNURL nobody is shown, and a refresh never
 *   withdraws one registered elsewhere.
 * - Concurrent callers share one claim. A failed claim isn't kept, so the next call retries.
 * - A new Arkade address (a signer rotation, say) re-binds.
 *
 * The chained memo is adapted from BlueWallet's `_getLnurlReceiver` (`class/wallets/lightning-ark-wallet.ts`,
 * MIT License, Copyright (c) 2026 BlueWallet developers).
 */
export class LnurlReceiverCache {
  private current: Promise<{ arkadeAddress: string; receiver: Receiver }> | undefined;

  constructor(private readonly baseUrl: string) {}

  get(wallet: LnurlReceiverSource): Promise<Receiver> {
    // Chained on the previous call, so a concurrent caller waits for its claim and reuses it.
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

/** The server's Lightning bounds in whole sats, or `undefined` when it offers none usable. */
export function lightningReceiveLimits(payRequest: PayRequest): { minSat: number; maxSat: number } | undefined {
  const rail = lnurlRailLimits(payRequest).find((limits) => limits.type === 'lightning');
  if (!rail || !Number.isSafeInteger(rail.min) || !Number.isSafeInteger(rail.max) || rail.min <= 0 || rail.min > rail.max) return undefined;
  return { minSat: rail.min, maxSat: rail.max };
}

/**
 * What the solver keeps: the invoice amount less what the server quotes the wallet is credited.
 * 0 when the server quotes nothing usable.
 */
export function receiveFeeSat(answer: Pick<Bolt11Result, 'paymentQuote'>, invoiceSat: number): number {
  const receive = answer.paymentQuote?.receive;
  if (!receive || receive.unit !== 'msat' || !/^\d+$/.test(receive.amount)) return 0;
  const creditedSat = Math.floor(Number(receive.amount) / 1000);
  if (!Number.isSafeInteger(creditedSat) || creditedSat > invoiceSat) return 0;
  return invoiceSat - creditedSat;
}

/**
 * Asks the server for a BOLT11 of exactly `amountSat` on its `lightning` option and checks it:
 * this wallet's network, that amount, a payment hash, not expired, and a verify URL to track it.
 *
 * The invoice is for the typed amount, not a `receiveAmount`: the receive screens show
 * "received = amount - serviceFeeSat", and an LNURL-withdraw service pays exactly the amount it
 * was asked for. `serviceFeeSat` is the solver's cut from the server's quote.
 */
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

/** Resolves to `undefined` once `ms` pass; the timer is always cleared. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Rejects with `message` once `ms` pass; the timer is always cleared. Only the waiting stops:
 * `promise` itself runs on.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * One look at the invoice's verify URL. `{ preimage }` once it settled; `undefined` while it hasn't,
 * and on any error, logged, since the receive screens poll again.
 */
export async function lookUpSettlement(
  invoice: Pick<IssuedInvoice, 'verify' | 'bolt11'>,
  client: Pick<LnurlClient, 'pollVerify'> = createLnurlClient(),
  timeoutMs: number = LNURL_READ_TIMEOUT_MS
): Promise<{ preimage?: string } | undefined> {
  try {
    // timeoutMs 0: a single request; an unsettled answer throws LnurlTimeoutError.
    const status = await withTimeout(client.pollVerify(invoice.verify, { timeoutMs: 0, expect: { pr: invoice.bolt11 } }), timeoutMs);
    if (!status?.settled) return undefined;
    return status.kind === 'bolt11' && status.preimage ? { preimage: status.preimage } : {};
  } catch (error) {
    if (!(error instanceof LnurlTimeoutError)) console.log('ARKADE lnurl verify error:', error);
    return undefined;
  }
}
