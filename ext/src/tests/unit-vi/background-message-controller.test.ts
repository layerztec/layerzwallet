import assert from 'assert';
import { afterEach, expect, test, vi } from 'vitest';
import { EvmWallet } from '@shared/class/evm-wallet';
import { MessageType } from '@shared/types/IBackgroundCaller';
import { STORAGE_KEY_EVM_XPUB } from '@shared/types/IStorage';
import { NETWORK_BITCOIN, NETWORK_ROOTSTOCK } from '@shared/types/networks';
import { BackgroundCaller } from '../../modules/background-caller';
import { handleMessage } from '../../modules/background-message-controller';

vi.spyOn(console, 'log').mockImplementation(() => {});
vi.stubGlobal('location', { origin: 'chrome-extension://wallet' }); // the background script

const WALLET_PAGE: chrome.runtime.MessageSender = { origin: 'chrome-extension://wallet' };

afterEach(() => {
  vi.clearAllMocks();
});

test('BackgroundMessageController can handle messages SAVE_MNEMONIC', async () => {
  let staticCache: Record<string, any> = {};
  const getMockedMethod = vi.spyOn(chrome.storage.local, 'get').mockImplementation((key: any, callback: any) => {
    callback(staticCache);
  });
  const setMockedMethod2 = vi.spyOn(chrome.storage.local, 'set').mockImplementation((data: Record<any, any>) => {
    for (const key of Object.keys(data)) {
      staticCache[key] = data[key];
    }
  });

  // now, saving mnemonics

  let handleMessageDone = false;
  const response2 = handleMessage(
    {
      type: MessageType.SAVE_MNEMONIC,
      params: ['abandon abandon abandon abandon abandon abandon abandon abandon\nabandon abandon abandon ABOUT'],
    },
    WALLET_PAGE,
    (response) => {
      handleMessageDone = true;
      assert.strictEqual(response, true);
    }
  );

  while (!handleMessageDone) {
    console.info('checking', handleMessageDone);
    await new Promise((resolve) => setTimeout(resolve, 500)); // sleep to allow callback to fire
  }

  assert.deepStrictEqual(staticCache, {
    STORAGE_KEY_BTC_XPUB0: 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs',
    STORAGE_KEY_BTC_XPUB1: 'zpub6rFR7y4Q2AijF6Gk1bofHLs1d66hKFamhXWdWBup1Em25wfabZqkDqvaieV63fDQFaYmaatCG7jVNUpUiM2hAMo6SAVHcrUpSnHDpNzucB7',
    STORAGE_KEY_BTC_XPUB2: 'zpub6rFR7y4Q2AijHxf5H8YD9SZ1S1hrLi3PmbR9iJeVVZSJmK8R86EPCwBhyTaycoeXEVqLigViktQUy2tt3yLnvcZ7BcXz9QxHrLjaTeJn3xL',
    STORAGE_KEY_BTC_XPUB3: 'zpub6rFR7y4Q2AijKtJ66XKz29oDCtvXLTHgJ71fjNCS5kWGi97AcTfHkPPxL9GNPzR2TaqfcJx2WrcfQEHCjx7LcJz3jwwvQm4D1fcW7aiGxfT',
    STORAGE_KEY_BTC_XPUB4: 'zpub6rFR7y4Q2AijM8GBWicX3FmPEK8juiGC1TueN7qQzGFLTKQbFrQsgBwrco3DgKidS4DwYUC12UULUux5XvPtgzmy1HoDpDhGABnnEyBQzsL',
    STORAGE_KEY_BTC_XPUB5: 'zpub6rFR7y4Q2AijQjSx77gqZXw7AaQbpFuyD1YAZVjGDyWv4cPPMDQL5S2VbzHXp6wC5jLgawPtSMg5cRoC6UncmteTRF6PxeUemGdRm9fxuQM',
    STORAGE_KEY_EVM_XPUB: 'xpub6EF8jXqFeFEW5bwMU7RpQtHkzE4KJxcqJtvkCjJumzW8CPpacXkb92ek4WzLQXjL93HycJwTPUAcuNxCqFPKKU5m5Z2Vq4nCyh5CyPeBFFr',

    STORAGE_KEY_MNEMONIC: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  });
  assert.strictEqual(response2, true);

  // checking that it was saved:

  await new Promise((resolve) => setTimeout(resolve, 100)); // sleep to allow callback to fire
  expect(setMockedMethod2).toHaveBeenCalledTimes(8);
  expect(getMockedMethod).toHaveBeenCalledTimes(0);

  // confirm mnemonic not encrypted though present
  const encrypted = await BackgroundCaller.hasEncryptedMnemonic();
  assert.strictEqual(encrypted, false);

  // "encrypt" it
  staticCache.STORAGE_KEY_MNEMONIC = 'encrypted://';

  const encrypted2 = await BackgroundCaller.hasEncryptedMnemonic();
  assert.strictEqual(encrypted2, true);

  expect(getMockedMethod).toHaveBeenCalledTimes(2); // `hasEncryptedMnemonic()` had to read storage, thus triggering `get`mock
});

test('BackgroundMessageController can handle message OPEN_POPUP', async () => {
  const openMockedMethod = vi.spyOn(chrome.windows, 'create').mockImplementation(() => {});

  let callbackCalled = false;

  handleMessage(
    {
      type: MessageType.OPEN_POPUP,
      params: [
        // method
        'personal_sign&from=other.example',
        // params
        ['0x4578616d706c652060706572736f6e616c5f7369676e60206d657373616765', '0xF5e61719675B46848572249b65DC6d9D83E7180A', 'Example password'],
        // id
        111,
        // from
        'other.example',
      ],
    },
    { origin: 'https://metamask.github.io', tab: { id: 666 } } as chrome.runtime.MessageSender,
    () => {
      callbackCalled = true;
    }
  );

  await new Promise((resolve) => setTimeout(resolve, 100)); // sleep to allow callback to fire
  assert.ok(!callbackCalled); // not called because popup returns result waaay later, via async messaging

  expect(openMockedMethod.mock.calls.map(([createData]) => createData)).toEqual([
    {
      url: 'popup.html#/action?method=personal_sign%26from%3Dother.example&id=111&params=%5B%220x4578616d706c652060706572736f6e616c5f7369676e60206d657373616765%22%2C%220xF5e61719675B46848572249b65DC6d9D83E7180A%22%2C%22Example%20password%22%5D&from=metamask.github.io',
      type: 'popup',
      focused: true,
      width: 600,
      height: 800,
      left: 200,
      top: 100,
    },
  ]);
});

test('BackgroundMessageController answers a content script only what it needs', async () => {
  const contentScript = { origin: 'https://site.example', tab: { id: 666 } } as chrome.runtime.MessageSender;
  const ask = (type: MessageType, sender: chrome.runtime.MessageSender, params: unknown[] = []) => new Promise((resolve) => void handleMessage({ type, params } as any, sender, resolve));
  const refused = { error: true, message: 'Not allowed' };

  for (const type of Object.values(MessageType).filter((value) => typeof value === 'number')) {
    if ([MessageType.LOG, MessageType.OPEN_POPUP].includes(type)) continue;
    expect(await ask(type, contentScript), type).toEqual(refused);
  }
  expect(await ask(MessageType.GET_MASTER_SEED, {})).toEqual(refused);

  expect(await ask(MessageType.GET_ADDRESS, contentScript, [NETWORK_BITCOIN, 0])).toEqual(refused);
  expect(await ask(MessageType.OPEN_POPUP, { ...contentScript, origin: 'null' }, ['personal_sign', [], 1, 'other.example'])).toMatchObject({ error: true }); // a sandboxed page

  expect(await ask(MessageType.LOG, contentScript)).toBeUndefined();
  const xpub = EvmWallet.mnemonicToXpub('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  vi.spyOn(chrome.storage.local, 'get').mockImplementation((_key: any, callback: any) => callback({ [STORAGE_KEY_EVM_XPUB]: xpub }));
  expect(await ask(MessageType.GET_ADDRESS, contentScript, [NETWORK_ROOTSTOCK, 0])).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  expect(await ask(MessageType.GET_MASTER_SEED, WALLET_PAGE)).toBe('');
});
