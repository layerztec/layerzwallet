import React, { createContext, ReactNode, useEffect, useState } from 'react';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import { IStorage, STORAGE_KEY_EVM_XPUB } from '../types/IStorage';

export enum EStep {
  LOADING = 1,
  INTRO = 2,
  UNLOCK_PASSWORD = 3,
  TOS = 4,
  READY = 5,
  PASSWORD = 6,
  WALLET_UNREADABLE = 7,
}

interface IInitializationContext {
  step: EStep;
  setStep: React.Dispatch<React.SetStateAction<EStep>>;
}

export const InitializationContext = createContext<IInitializationContext>({
  step: EStep.LOADING,
  setStep: () => {
    throw new Error('This should never happen');
  },
});

type Platform = 'EXT' | 'MOBILE' | 'DESKTOP';

interface InitializationProviderProps {
  children: ReactNode;
  storage: IStorage;
  backgroundCaller: IBackgroundCaller;
  platform: Platform;
}

type InitializationCaller = Pick<IBackgroundCaller, 'hasAcceptedTermsOfService' | 'hasMnemonic' | 'hasEncryptedMnemonic' | 'getMasterSeed' | 'getMnemonicForVerification' | 'setMasterSeed'>;

export async function resolveInitialStep(backgroundCaller: InitializationCaller, storage: IStorage, platform: Platform): Promise<EStep> {
  const hasAcceptedTermsOfService = await backgroundCaller.hasAcceptedTermsOfService();
  const hasMnemonic = await backgroundCaller.hasMnemonic();

  if (!hasMnemonic) {
    // wallet data without a readable seed: the seed is lost or cannot be read right now, and onboarding would put a new seed on top of it
    const hasWalletData = platform === 'MOBILE' && !!(await storage.getItem(STORAGE_KEY_EVM_XPUB));
    return hasWalletData ? EStep.WALLET_UNREADABLE : EStep.INTRO;
  }

  const hasEncryptedMnemonic = await backgroundCaller.hasEncryptedMnemonic();

  let hasMasterSeedLoaded: boolean = false;
  try {
    hasMasterSeedLoaded = !!(await backgroundCaller.getMasterSeed());
  } catch {}

  if ((platform === 'EXT' || platform === 'DESKTOP') && !hasEncryptedMnemonic) {
    // on EXT/DESKTOP its OBLIGATORY to encrypt seed since its less secure environment (seed sits in a plaintext file)
    return EStep.PASSWORD;
  }

  if (!hasAcceptedTermsOfService) {
    return EStep.TOS;
  }

  if (hasEncryptedMnemonic && !hasMasterSeedLoaded) {
    // seed is encrypted, we dont have seed cached, and we cant fully start without it. we demand password to decrypt it:
    return EStep.UNLOCK_PASSWORD;
  }

  if (!hasEncryptedMnemonic) {
    // caching master seed:
    const seed = await backgroundCaller.getMnemonicForVerification();
    if (seed) {
      await backgroundCaller.setMasterSeed(seed);
    }
  }

  return EStep.READY;
}

export const InitializationContextProvider: React.FC<InitializationProviderProps> = (props) => {
  const [step, setStep] = useState<EStep>(EStep.LOADING);
  const [hasInitialized, setHasInitialized] = useState(false);
  const backgroundCaller = props.backgroundCaller;
  const storage = props.storage;
  const platform = props.platform;

  // initial load:
  useEffect(() => {
    if (hasInitialized) {
      return;
    }

    (async () => {
      setStep(await resolveInitialStep(backgroundCaller, storage, platform));
      setHasInitialized(true);
    })();
  }, [backgroundCaller, storage, platform, hasInitialized]);

  return <InitializationContext.Provider value={{ step, setStep }}>{step === EStep.LOADING ? null : props.children}</InitializationContext.Provider>;
};
