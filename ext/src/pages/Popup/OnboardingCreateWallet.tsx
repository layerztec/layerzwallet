import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import React, { useContext, useEffect, useState } from 'react';

import { MnemonicWordGrid } from '../../components/onboarding/MnemonicWordGrid';
import { OnboardingPrimaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { BackgroundCaller } from '../../modules/background-caller';

/** The phrase that this page has created. It is shown again after a step back. */
let created: Promise<string> | undefined;

const OnboardingCreateWallet: React.FC = () => {
  const [recoveryPhrase, setRecoveryPhrase] = useState<string>('');
  const { setStep } = useContext(InitializationContext);

  const handleNext = async () => {
    setStep(EStep.PASSWORD);
  };

  useEffect(() => {
    (async () => {
      const hasMnemonic = await BackgroundCaller.hasMnemonic();

      if (!created && !hasMnemonic) {
        created = BackgroundCaller.createMnemonic().then(({ mnemonic }) => mnemonic);
        created.catch(() => (created = undefined));
      }

      const mnemonic = await created;
      if (!mnemonic || mnemonic !== (await BackgroundCaller.getMnemonicForVerification())) {
        // Another page has set up a wallet. This one starts anew, without the seed it may still hold.
        window.location.reload();
        return;
      }

      await BackgroundCaller.setMasterSeed(mnemonic);
      setRecoveryPhrase(mnemonic);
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
