import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import React, { useContext, useEffect, useState } from 'react';

import { MnemonicWordGrid } from '../../components/onboarding/MnemonicWordGrid';
import { OnboardingPrimaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { BackgroundCaller } from '../../modules/background-caller';
import { closeOtherWalletPages } from '../../modules/wallet-pages';

const OnboardingCreateWallet: React.FC = () => {
  const [recoveryPhrase, setRecoveryPhrase] = useState<string>('');
  const { setStep } = useContext(InitializationContext);

  const handleNext = async () => {
    setStep(EStep.PASSWORD);
  };

  useEffect(() => {
    (async () => {
      await closeOtherWalletPages();
      const hasMnemonic = await BackgroundCaller.hasMnemonic();

      if (!hasMnemonic) {
        const response = await BackgroundCaller.createMnemonic();
        await BackgroundCaller.setMasterSeed(response.mnemonic);
        setRecoveryPhrase(response.mnemonic);
      }
    })();
  }, []);

  const words = recoveryPhrase ? recoveryPhrase.split(' ') : [];

  return (
    <OnboardingShell
      bodyAlign="top"
      showSettings={false}
      footer={
        <OnboardingPrimaryButton onClick={handleNext} disabled={!recoveryPhrase} showArrow>
          Next
        </OnboardingPrimaryButton>
      }
    >
      <h1 className="onboarding-title onboarding-title--sm">Your secret recovery phrase</h1>
      <p className="onboarding-subtitle">Write down these 12 words in numerical order and keep them in a secure place. Never share them with anyone.</p>
      <MnemonicWordGrid words={words} loading={!recoveryPhrase} />
    </OnboardingShell>
  );
};

export default OnboardingCreateWallet;
