import { describe, expect, it, vi } from 'vitest';

import { EStep, resolveInitialStep } from '../../hooks/InitializationContext';
import { ENCRYPTED_PREFIX, IStorage, STORAGE_KEY_EVM_XPUB } from '../../types/IStorage';

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

function makeCaller(state: { mnemonic?: string; acceptedTos?: boolean; masterSeed?: string }) {
  return {
    state,
    hasAcceptedTermsOfService: async () => !!state.acceptedTos,
    hasMnemonic: async () => !!state.mnemonic,
    hasEncryptedMnemonic: async () => !!state.mnemonic && state.mnemonic.startsWith(ENCRYPTED_PREFIX),
    getMnemonicForVerification: async () => (state.mnemonic && !state.mnemonic.startsWith(ENCRYPTED_PREFIX) ? state.mnemonic : null),
    getMasterSeed: async () => {
      if (!state.masterSeed) throw new Error('No master seed');
      return state.masterSeed;
    },
    setMasterSeed: async (seed: string) => {
      state.masterSeed = seed;
    },
  };
}

function makeStorage(items: Record<string, string> = {}): IStorage {
  return {
    getItem: async (key) => items[key] ?? '',
    setItem: async (key, value) => {
      items[key] = value;
    },
  };
}

describe('resolveInitialStep', () => {
  it('starts onboarding when there is no seed and no wallet data', async () => {
    expect(await resolveInitialStep(makeCaller({}), makeStorage(), 'MOBILE')).toBe(EStep.INTRO);
  });

  it('does not start onboarding on mobile when wallet data exists but the seed cannot be read', async () => {
    const storage = makeStorage({ [STORAGE_KEY_EVM_XPUB]: 'xpub6-of-the-wallet-that-was-here' });
    expect(await resolveInitialStep(makeCaller({}), storage, 'MOBILE')).toBe(EStep.WALLET_UNREADABLE);
  });

  it('reads the seed once when it comes back empty, so the error of that read is still there to report', async () => {
    const caller = makeCaller({});
    const hasEncryptedMnemonic = vi.spyOn(caller, 'hasEncryptedMnemonic');
    const storage = makeStorage({ [STORAGE_KEY_EVM_XPUB]: 'xpub6-of-the-wallet-that-was-here' });

    await resolveInitialStep(caller, storage, 'MOBILE');

    expect(hasEncryptedMnemonic).not.toHaveBeenCalled();
  });

  it('keeps starting onboarding on extension and desktop when the seed is missing', async () => {
    const storage = makeStorage({ [STORAGE_KEY_EVM_XPUB]: 'xpub6-of-the-wallet-that-was-here' });
    expect(await resolveInitialStep(makeCaller({}), storage, 'EXT')).toBe(EStep.INTRO);
    expect(await resolveInitialStep(makeCaller({}), storage, 'DESKTOP')).toBe(EStep.INTRO);
  });

  it('is ready with a plain seed and accepted terms, and caches the master seed', async () => {
    const caller = makeCaller({ mnemonic: MNEMONIC, acceptedTos: true });
    const storage = makeStorage({ [STORAGE_KEY_EVM_XPUB]: 'xpub6-of-this-wallet' });
    expect(await resolveInitialStep(caller, storage, 'MOBILE')).toBe(EStep.READY);
    expect(caller.state.masterSeed).toBe(MNEMONIC);
  });

  it('asks for terms of service when they are not accepted yet', async () => {
    expect(await resolveInitialStep(makeCaller({ mnemonic: MNEMONIC }), makeStorage(), 'MOBILE')).toBe(EStep.TOS);
  });

  it('asks for the password when the seed is encrypted and not unlocked', async () => {
    const caller = makeCaller({ mnemonic: ENCRYPTED_PREFIX + 'ciphertext', acceptedTos: true });
    expect(await resolveInitialStep(caller, makeStorage(), 'MOBILE')).toBe(EStep.UNLOCK_PASSWORD);
  });

  it('demands a password on extension and desktop while the seed is not encrypted', async () => {
    const caller = makeCaller({ mnemonic: MNEMONIC, acceptedTos: true });
    expect(await resolveInitialStep(caller, makeStorage(), 'EXT')).toBe(EStep.PASSWORD);
    expect(await resolveInitialStep(caller, makeStorage(), 'DESKTOP')).toBe(EStep.PASSWORD);
  });
});
