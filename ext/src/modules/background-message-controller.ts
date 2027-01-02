import assert from 'assert';

import * as BlueElectrum from '@shared/blue_modules/BlueElectrum';
import { EvmWallet } from '@shared/class/evm-wallet';
import { BreezWallet } from '@shared/class/wallets/breez-wallet';
import { WatchOnlyWallet } from '@shared/class/wallets/watch-only-wallet';
import { getDeviceID } from '@shared/modules/device-id';
import { clearWalletCache, lazyInitWallet, sanitizeAndValidateMnemonic, saveBitcoinXpubs, saveWalletState, setMasterSeed, getMasterSeed } from '@shared/modules/wallet-utils';
import { IBackgroundCaller, MessageType, MessageTypeMap, OpenPopupRequest, ProcessRPCRequest } from '@shared/types/IBackgroundCaller';
import { ENCRYPTED_PREFIX, STORAGE_KEY_EVM_XPUB, STORAGE_KEY_MNEMONIC } from '@shared/types/IStorage';
import {
  NETWORK_ARK,
  NETWORK_ARK_MUTINYNET,
  NETWORK_BITCOIN,
  NETWORK_LIQUID,
  NETWORK_LIQUID_TESTNET,
  NETWORK_RGB,
  NETWORK_RGB_TESTNET,
  NETWORK_ROOTSTOCK,
  NETWORK_SPARK,
  NETWORK_STACKS,
} from '@shared/types/networks';
import { Csprng } from '../../src/class/rng';
import { LayerzStorage } from '../class/layerz-storage';
import { SecureStorage } from '../class/secure-storage';
import { encrypt } from '../modules/encryption';
import { ArkWallet } from '@shared/class/wallets/ark-wallet';
import { StacksWallet } from '@shared/class/wallets/stacks-wallet';
import { HDSegwitBech32Wallet } from '@shared/class/wallets/hd-segwit-bech32-wallet';

// All possible background messages with their params
type TBackgroundMessage = { [K in keyof MessageTypeMap]: { type: K; params: MessageTypeMap[K]['params'] } }[keyof MessageTypeMap];
// Function type for sending a response from background
type TSendResponse = (response: MessageTypeMap[keyof MessageTypeMap]['response'] | { error: true; message: string }) => void;
// Allowed method names for background executor
type TMethods = 'getAddress' | 'saveMnemonic' | 'createMnemonic' | 'getBtcBalance' | 'encryptMnemonic' | 'getBtcSendData' | 'clear' | 'getMasterSeed' | 'setMasterSeed';

async function handleOpenPopup([method, params, id]: OpenPopupRequest, sender: chrome.runtime.MessageSender, sendResponse: (response?: any) => void) {
  if (!sender.tab?.id) {
    console.error('Cannot open popup: sender.tab?.id is missing');
    sendResponse({ error: true, message: 'Cannot open popup: sender.tab?.id is missing' });
    return;
  }

  if (!sender.origin || sender.origin === 'null') {
    sendResponse({ error: true, message: 'Cannot open popup: a sandboxed page has no name' });
    return;
  }

  const from = new URL(sender.origin).hostname; // the name of the site as the browser knows it, not the one in the message
  const request: ProcessRPCRequest = { method, params, id, from };
  openPopupWindow(request, sendResponse);
}

function openPopupWindow(request: ProcessRPCRequest, sendResponse: (response?: any) => void) {
  const params = encodeURIComponent(JSON.stringify(request.params));

  chrome.windows.getCurrent({ populate: true }, function (currentWindow) {
    const left = (currentWindow?.left ?? 0) + 200;
    const top = (currentWindow?.top ?? 0) + 100;

    chrome.windows.create(
      {
        url: `popup.html#/action?method=${encodeURIComponent(request.method)}&id=${encodeURIComponent(request.id)}&params=${params}&from=${encodeURIComponent(request.from)}`,
        type: 'popup',
        focused: true,
        width: 600,
        height: 800,
        left,
        top,
      },
      () => {
        console.log('Window created');
        sendResponse({ success: true });
      }
    );
  });
}

export const BackgroundExtensionExecutor: Pick<IBackgroundCaller, TMethods> = {
  getMasterSeed(): Promise<string> {
    return Promise.resolve(getMasterSeed());
  },

  setMasterSeed(seed: string): Promise<void> {
    return setMasterSeed(seed);
  },

  async getAddress(network, accountNumber) {
    if (network === NETWORK_BITCOIN) {
      const wallet = await lazyInitWallet(network, accountNumber, LayerzStorage, SecureStorage);
      assert(wallet instanceof WatchOnlyWallet);
      const address = await wallet.getAddressAsync();
      await saveWalletState(LayerzStorage, wallet, network, accountNumber);
      return address;
    } else if (network === NETWORK_ARK_MUTINYNET || network === NETWORK_ARK) {
      const aw = await lazyInitWallet(network, accountNumber, LayerzStorage, SecureStorage);
      assert(aw instanceof ArkWallet);
      return await aw.getOffchainReceiveAddress();
    } else if (network === NETWORK_STACKS) {
      const aw = await lazyInitWallet(network, accountNumber, LayerzStorage, SecureStorage);
      assert(aw instanceof StacksWallet);
      return await aw.getOffchainReceiveAddress();
    } else if (network === NETWORK_SPARK) {
      throw new Error('this should never happen: temporarily executed on the spot in the BackgroundCaller'); // fixme
    } else if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
      throw new Error('this should never happen: RGB runs in the Popup context (WASM + IndexedDB) via BackgroundCaller');
    } else if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) {
      const wallet = await lazyInitWallet(network, accountNumber, LayerzStorage, SecureStorage);
      assert(wallet instanceof BreezWallet);
      const address = wallet.getAddressLiquid();
      return address;
    } else {
      const xpub = await LayerzStorage.getItem(STORAGE_KEY_EVM_XPUB);
      return EvmWallet.xpubToAddress(xpub, accountNumber);
    }
  },

  async saveMnemonic(mnemonic) {
    let sanitizedMnemonic = mnemonic;
    try {
      sanitizedMnemonic = sanitizeAndValidateMnemonic(mnemonic);
    } catch (error) {
      return false;
    }

    const xpub = EvmWallet.mnemonicToXpub(sanitizedMnemonic);
    await LayerzStorage.setItem(STORAGE_KEY_EVM_XPUB, xpub);
    await saveBitcoinXpubs(LayerzStorage, sanitizedMnemonic);
    // we are saving master mnemonic at the end, so that if any of the above fails, we don't end up with a partially working wallet
    await SecureStorage.setItem(STORAGE_KEY_MNEMONIC, sanitizedMnemonic);

    return true;
  },

  async createMnemonic() {
    const mnemonic = await EvmWallet.generateMnemonic(Csprng);
    const xpub = EvmWallet.mnemonicToXpub(mnemonic);

    await SecureStorage.setItem(STORAGE_KEY_MNEMONIC, mnemonic);
    await LayerzStorage.setItem(STORAGE_KEY_EVM_XPUB, xpub);
    await saveBitcoinXpubs(LayerzStorage, mnemonic);

    return { mnemonic };
  },

  async getBtcBalance(accountNumber) {
    if (!BlueElectrum.mainConnected) {
      await BlueElectrum.connectMain();
    }

    const wallet = await lazyInitWallet(NETWORK_BITCOIN, accountNumber, LayerzStorage, SecureStorage);
    assert(wallet instanceof WatchOnlyWallet);
    await wallet.fetchBalance();
    await saveWalletState(LayerzStorage, wallet, NETWORK_BITCOIN, accountNumber);

    return {
      confirmed: wallet.getBalance(),
      unconfirmed: wallet.getUnconfirmedBalance(),
    };
  },

  async encryptMnemonic(password) {
    const mnemonic = await SecureStorage.getItem(STORAGE_KEY_MNEMONIC);

    if (mnemonic.startsWith(ENCRYPTED_PREFIX)) {
      return {
        success: false,
        message: 'Cannot encrypt mnemonic that is already encrypted',
      };
    }

    const deviceId = await getDeviceID(LayerzStorage, Csprng);
    const encrypted = await encrypt(Csprng, mnemonic, password, deviceId);

    if (encrypted) {
      await SecureStorage.setItem(STORAGE_KEY_MNEMONIC, ENCRYPTED_PREFIX + encrypted);
      return { success: true };
    } else {
      return { success: false };
    }
  },

  async getBtcSendData(accountNumber) {
    if (!BlueElectrum.mainConnected) {
      await BlueElectrum.connectMain();
    }
    const wallet = await lazyInitWallet(NETWORK_BITCOIN, accountNumber, LayerzStorage, SecureStorage);
    assert(wallet instanceof WatchOnlyWallet);
    await wallet.fetchBalance();
    await wallet.fetchUtxo();
    const changeAddress = await wallet.getChangeAddressAsync();
    const utxos = wallet.getUtxo();
    await saveWalletState(LayerzStorage, wallet, NETWORK_BITCOIN, accountNumber);
    assert(wallet._hdWalletInstance instanceof HDSegwitBech32Wallet, 'Internal error: not an instance of HDSegwitBech32Wallet');

    return {
      utxos,
      changeAddress,
      extraProperties: {
        internal_addresses_cache: wallet._hdWalletInstance.internal_addresses_cache,
        external_addresses_cache: wallet._hdWalletInstance.external_addresses_cache,
        next_free_address_index: wallet._hdWalletInstance.next_free_address_index,
        next_free_change_address_index: wallet._hdWalletInstance.next_free_change_address_index,
      },
    };
  },

  async clear() {
    await clearWalletCache();
  },
};

const callBackgroundMethod = async (method: Function, params: any, sendResponse: Function) => {
  setTimeout(async () => {
    try {
      const result = await method(...params);
      sendResponse(result);
    } catch (error: any) {
      sendResponse({ error: true, message: error.message });
    }
  }, 1);
};

const MessageHandlerMap = {
  [MessageType.GET_ADDRESS]: BackgroundExtensionExecutor.getAddress,
  [MessageType.SAVE_MNEMONIC]: BackgroundExtensionExecutor.saveMnemonic,
  [MessageType.CREATE_MNEMONIC]: BackgroundExtensionExecutor.createMnemonic,
  [MessageType.GET_BTC_BALANCE]: BackgroundExtensionExecutor.getBtcBalance,
  [MessageType.ENCRYPT_MNEMONIC]: BackgroundExtensionExecutor.encryptMnemonic,
  [MessageType.GET_BTC_SEND_DATA]: BackgroundExtensionExecutor.getBtcSendData,
  [MessageType.CLEAR]: BackgroundExtensionExecutor.clear,
  [MessageType.GET_MASTER_SEED]: BackgroundExtensionExecutor.getMasterSeed,
  [MessageType.SET_MASTER_SEED]: BackgroundExtensionExecutor.setMasterSeed,
};

// All that the content script asks for, see `processRPC`. It runs in the process of a web page, so it gets nothing else.
const isForContentScript = (msg: TBackgroundMessage) =>
  msg.type === MessageType.LOG || msg.type === MessageType.OPEN_POPUP || (msg.type === MessageType.GET_ADDRESS && msg.params[0] === NETWORK_ROOTSTOCK);

export function handleMessage(msg: TBackgroundMessage, sender: chrome.runtime.MessageSender, sendResponse: TSendResponse) {
  const isWalletPage = sender.origin === globalThis.location.origin;
  if (!isWalletPage && !isForContentScript(msg)) {
    sendResponse({ error: true, message: 'Not allowed' });
    return;
  }

  if (msg.type in MessageHandlerMap) {
    const method = MessageHandlerMap[msg.type as keyof typeof MessageHandlerMap];
    callBackgroundMethod(method, msg.params, sendResponse);
    return true;
  }

  switch (msg.type) {
    case MessageType.LOG:
      console.log(msg.params);
      sendResponse();
      return;

    case MessageType.OPEN_POPUP:
      setTimeout(() => handleOpenPopup(msg.params, sender, sendResponse), 0);
      return true;

    default:
      console.log('Unknown message type received:', msg);
      sendResponse({ error: true, message: 'Unknown message type received' });
      break;
  }
}
