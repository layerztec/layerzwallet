import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { FileText } from 'lucide-react';
import React, { useContext, useState } from 'react';
import { useNavigate } from 'react-router';

import { OnboardingPrimaryButton, OnboardingSecondaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { BackgroundCaller } from '../../modules/background-caller';

const OnboardingIntro: React.FC = () => {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const { setAccountNumber } = useContext(AccountNumberContext);
  const [showWarning, setShowWarning] = useState(false);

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
              await BackgroundCaller.acceptTermsOfService();
              setAccountNumber(0);

              setStep(EStep.READY);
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
