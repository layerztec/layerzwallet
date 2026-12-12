/**
 * PORTED FROM  https://github.com/BlueWallet/BlueWallet/
 * LICENSE: MIT
 */
import * as bitcoin from 'bitcoinjs-lib';
import { CoinSelectOutput, CoinSelectReturnInput, CoinSelectUtxo } from 'coinselect';

import { TBitcoinUnit } from '../../models/bitcoinUnits';
import { HDSegwitBech32Wallet } from './hd-segwit-bech32-wallet';
import { LegacyWallet } from './legacy-wallet';
import { SegwitBech32Wallet } from './segwit-bech32-wallet';
import { SegwitP2SHWallet } from './segwit-p2sh-wallet';
import { TaprootWallet } from './taproot-wallet';
import { WatchOnlyWallet } from './watch-only-wallet';

/**
 * An unspent output as the wallet stores it (`_utxo`, `getUtxo()`, CoinControl).
 * BlueElectrum.multiGetUtxoByAddress builds it from the raw electrum listunspent row; the wallet then adds
 * txhex (legacy inputs), confirmations and wif.
 */
export type Utxo = {
  height: number;
  address: string;
  txid: string;
  vout: number;
  value: number;

  txhex?: string;
  confirmations?: number;
  wif?: string | false;
};

/**
 * What createTransaction / coinselect need from a utxo. A stored `Utxo` satisfies it.
 */
export interface CreateTransactionUtxo extends CoinSelectUtxo {}

/**
 * if address is missing and `script.hex` is set - this is a custom script (like OP_RETURN)
 */
export type CreateTransactionTarget = {
  address?: string;
  value?: number;
  script?: {
    length?: number; // either length or hex should be present
    hex?: string;
  };
};

export type CreateTransactionResult = {
  tx?: bitcoin.Transaction;
  inputs: CoinSelectReturnInput[];
  outputs: CoinSelectOutput[];
  fee: number;
  psbt: bitcoin.Psbt;
};

export type TransactionInput = {
  // a coinbase input has `coinbase` instead of txid, vout and scriptSig
  txid?: string;
  vout?: number;
  scriptSig?: { asm: string; hex: string };
  coinbase?: string;
  txinwitness?: string[];
  sequence: number;
  addresses?: string[];
  address?: string;
  value?: number;
};

export type TransactionOutput = {
  value: number;
  n: number;
  scriptPubKey: {
    asm: string;
    hex: string;
    reqSigs?: number;
    type: string;
    // bitcoin core 22.0.0+ sends `address` instead of `reqSigs` and `addresses`. OP_RETURN and such have none of them
    addresses?: string[];
    address?: string;
  };
};

export interface DecodedInvoice {
  destination: string;
  payment_hash: string;
  num_satoshis: number;
  num_millisatoshis: number;
  timestamp: number;
  expiry: number;
  description: string;
  description_hash: string;
  fallback_addr: string;
  cltv_expiry: string;
  route_hints: unknown[];
}

export type LightningTransaction = {
  memo?: string;
  type?: 'user_invoice' | 'payment_request' | 'bitcoind_tx' | 'paid_invoice';
  payment_hash?: string | { data: number[] }; // lndhub serializes a Buffer
  category?: 'receive';
  timestamp: number; // seconds, not milliseconds
  expire_time?: number;
  ispaid?: boolean;
  // Terminal non-success state (failed/refunded/expired swap). Distinct from
  // `ispaid:false`, which on its own only means "not settled yet" and is also
  // true for in-flight rows. Consumers that gate on pending vs. dead state
  // (e.g. the wallet-card pending pill) must treat `failed` rows as terminal.
  failed?: boolean;
  walletID?: string;
  value?: number;
  amt?: number;
  fee?: number;
  payment_preimage?: string;
  payment_request?: string;
  description?: string;
};

export type Transaction = {
  txid: string;
  hash: string;
  version: number;
  size: number;
  vsize: number;
  weight: number;
  locktime: number;
  inputs: TransactionInput[];
  outputs: TransactionOutput[];
  // Confirmation-only fields: absent on mempool (unconfirmed) responses.
  blockhash?: string;
  confirmations?: number;
  time?: number;
  blocktime?: number;
  timestamp: number; // seconds, not milliseconds
  value?: number;
  /** only when the row came straight from an electrum server that reports it */
  fee?: number;

  /**
   * if known, who is on the other end of the transaction (BIP47 payment code)
   */
  counterparty?: string;
};

/**
 * Deep partial type for testing
 * https://stackoverflow.com/questions/61132262/typescript-deep-partial/61132308#61132308
 */
export type DeepPartial<T> = T extends object
  ? {
      [P in keyof T]?: DeepPartial<T[P]>;
    }
  : T;

/**
 * in some cases we add additional data to each tx object so the code that works with that transaction can find the
 * wallet that owns it etc
 */
export type ExtendedTransaction = Transaction & {
  walletID: string;
  walletPreferredBalanceUnit: TBitcoinUnit;
};

export type TWallet = HDSegwitBech32Wallet | LegacyWallet | SegwitBech32Wallet | SegwitP2SHWallet | TaprootWallet | WatchOnlyWallet;
