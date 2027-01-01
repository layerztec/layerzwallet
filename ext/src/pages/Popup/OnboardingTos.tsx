import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { InitializationContext, resolveInitialStep } from '@shared/hooks/InitializationContext';
import { STORAGE_KEY_RGB_JUST_IMPORTED } from '@shared/types/IStorage';
import { FileText } from 'lucide-react';
import React, { useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { LayerzStorage } from '../../class/layerz-storage';
import { OnboardingPrimaryButton, OnboardingSecondaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { closeOtherWalletPages } from '../../modules/wallet-pages';

const OnboardingIntro: React.FC = () => {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const { setAccountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [showWarning, setShowWarning] = useState(false);

  // A page opened anew in the middle of an import still goes through the check of the RGB backup. The check needs the seed,
  // which the background script may have lost by now.
  useEffect(() => {
    (async () => {
      if ((await LayerzStorage.getItem(STORAGE_KEY_RGB_JUST_IMPORTED)) !== '1') return;
      const hasSeed = await BackgroundCaller.getMasterSeed().then(Boolean, () => false);
      if (!hasSeed) await BackgroundCaller.setMasterSeed(await askMnemonic());
      navigate('/onboarding-verifying-rgb-backup', { replace: true });
    })().catch(console.error); // no password given: the terms stay
    // once, when the screen opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <OnboardingShell
      bodyAlign="top"
      footer={
        <>
          {showWarning && (
            <p className="onboarding-error" role="alert">
              It's impossible to continue without accepting the Terms of Service.
            </p>
          )}
          <OnboardingPrimaryButton
            onClick={async () => {
              await closeOtherWalletPages();
              await BackgroundCaller.acceptTermsOfService();
              setAccountNumber(0);

              // The seed may be gone since the password was set, with the background script: then the password comes first.
              setStep(await resolveInitialStep(BackgroundCaller, LayerzStorage, 'EXT'));
              navigate('/');
            }}
          >
            Accept Terms
          </OnboardingPrimaryButton>
          <OnboardingSecondaryButton
            onClick={() => {
              setShowWarning(true);
            }}
          >
            Do Not Accept
          </OnboardingSecondaryButton>
        </>
      }
    >
      <div className="onboarding-icon onboarding-icon--tile" aria-hidden>
        <FileText size={32} />
      </div>
      <h1 className="onboarding-title">Terms of service</h1>
      <p className="onboarding-terms">
        This software is provided as a Developer Preview for testing and evaluation purposes only. It is offered "as is" without any warranties, express or implied. The author assumes no liability or
        responsibility for any loss, damages, or issues arising from its use, including but not limited to financial loss or data security breaches. By using this software, you acknowledge that it is
        a non-custodial tool and accept full responsibility for managing your own Bitcoin and private keys. Use at your own risk.
      </p>
    </OnboardingShell>
  );
};

export default OnboardingIntro;
