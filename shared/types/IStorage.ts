export const STORAGE_KEY_MNEMONIC = 'STORAGE_KEY_MNEMONIC';
export const ENCRYPTED_PREFIX = 'encrypted://';
export const STORAGE_KEY_BTC_XPUB = 'STORAGE_KEY_BTC_XPUB';
export const STORAGE_KEY_EVM_XPUB = 'STORAGE_KEY_EVM_XPUB';
export const STORAGE_KEY_WHITELIST = 'STORAGE_KEY_WHITELIST';
export const STORAGE_KEY_ACCEPTED_TOS = 'STORAGE_KEY_ACCEPTED_TOS';
export const STORAGE_KEY_SERIALIZED = 'STORAGE_KEY_SERIALIZED';
export const STORAGE_KEY_SETTINGS = 'STORAGE_KEY_SETTINGS';
export const STORAGE_KEY_SEED_VERIFIED = 'STORAGE_KEY_SEED_VERIFIED';
/** One-shot onboarding flag: seed was just imported (vs freshly created), so the post-password step routes through the
 * RGB VSS reachability gate. Persistent storage on purpose: an MV3 popup loses sessionStorage whenever it closes. */
export const STORAGE_KEY_RGB_JUST_IMPORTED = 'STORAGE_KEY_RGB_JUST_IMPORTED';
export const STORAGE_KEY_SIDESHIFT_TRANSFERS = 'STORAGE_KEY_SIDESHIFT_TRANSFERS';
export const STORAGE_KEY_NATIVE_DEPOSIT_TRANSFERS = 'STORAGE_KEY_NATIVE_DEPOSIT_TRANSFERS';
export const STORAGE_KEY_GARDEN_TRANSFERS = 'STORAGE_KEY_GARDEN_TRANSFERS';
export const STORAGE_KEY_SYMBIOSIS_TRANSFERS = 'STORAGE_KEY_SYMBIOSIS_TRANSFERS';
export const STORAGE_KEY_FLASHNET_TRANSFERS = 'STORAGE_KEY_FLASHNET_TRANSFERS';
export const STORAGE_KEY_SPARK_EXIT_TRANSFERS = 'STORAGE_KEY_SPARK_EXIT_TRANSFERS';
export const STORAGE_KEY_SPARK_REFUNDED_DEPOSITS = 'STORAGE_KEY_SPARK_REFUNDED_DEPOSITS';
export const STORAGE_KEY_SPARK_LN_INVOICE_IDS = 'STORAGE_KEY_SPARK_LN_INVOICE_IDS';
/** Set per network once the RGB wallet has opened here; for one created with cloud backup on, only after its first
 *  upload. From then on an empty wallet that is told "no backup" does not open (see .agents/rgb.md). */
export const STORAGE_KEY_RGB_INITIALIZED = 'STORAGE_KEY_RGB_INITIALIZED';
/** Persistent ledger of RGB backup state per network/account: pending mutation count + last failure classification.
 *  Survives force-quit so the warning banner can't be hidden by killing the app. See .agents/rgb.md. */
export const STORAGE_KEY_RGB_BACKUP_STATE = 'STORAGE_KEY_RGB_BACKUP_STATE';
/** The text of the request for any asset and any amount that the RGB wallet last made for its own Receive screen,
 *  per network/account: the only request that screen shows again. See .agents/rgb.md. */
export const STORAGE_KEY_RGB_OWN_REQUEST = 'STORAGE_KEY_RGB_OWN_REQUEST';
/** The bitcoin address the RGB wallet shows on Receive and the count of incoming transactions it was given at, per
 *  network/account: the address is shown again until that count changes. See .agents/rgb.md. */
export const STORAGE_KEY_RGB_RECEIVE_ADDRESS = 'STORAGE_KEY_RGB_RECEIVE_ADDRESS';
export const STORAGE_KEY_RECEIVE_CTA = 'STORAGE_KEY_RECEIVE_CTA';

export interface IStorage {
  setItem(key: string, value: string): Promise<void>;
  getItem(key: string): Promise<string>;
}

export const getSerializedStorageKey = (network: string, accountNumber: number) => {
  return `${STORAGE_KEY_SERIALIZED}_${network}_${accountNumber}`;
};

export const getRgbInitializedStorageKey = (network: string) => {
  return `${STORAGE_KEY_RGB_INITIALIZED}_${network}`;
};

export const getRgbBackupStateStorageKey = (network: string, accountNumber: number) => {
  return `${STORAGE_KEY_RGB_BACKUP_STATE}_${network}_${accountNumber}`;
};

export const getRgbOwnRequestStorageKey = (network: string, accountNumber: number) => {
  return `${STORAGE_KEY_RGB_OWN_REQUEST}_${network}_${accountNumber}`;
};

export const getRgbReceiveAddressStorageKey = (network: string, accountNumber: number) => {
  return `${STORAGE_KEY_RGB_RECEIVE_ADDRESS}_${network}_${accountNumber}`;
};
