import React, { useContext, useState } from 'react';
import { useNavigate } from 'react-router';

import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { OnboardingPrimaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { BackgroundCaller } from '../../modules/background-caller';
import { closeOtherWalletPages } from '../../modules/wallet-pages';
import { LayerzStorage } from '../../class/layerz-storage';
import { STORAGE_KEY_RGB_JUST_IMPORTED } from '@shared/types/IStorage';

export default function OnboardingCreatePassword() {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const [pass1, setPass1] = useState<string>('');
  const [pass2, setPass2] = useState<string>('');
  const arePasswordsEqual = pass1 && pass1 === pass2;
  const [validationError, setValidationError] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const handleSavePassword = async () => {
    if (pass1 !== pass2) {
      setValidationError('Passwords do not match');
      return;
    }

    setIsLoading(true);

    try {
      await closeOtherWalletPages();
      const { success } = await BackgroundCaller.encryptMnemonic(pass1);
      if (!success) {
        // Most likely the wallet has a password already, set before a step back or on another page. That one stays.
        setValidationError('This password was not set. Close the wallet and open it again to go on.');
        setIsLoading(false);
        return;
      }
      // On the import path (flag set in OnboardingImportWallet) the user passes a one-time check of the RGB backup
      // before the wallet opens. Create-wallet skips it: a new phrase has no backup to check. The gate route is registered in BOTH EStep.PASSWORD and
      // EStep.TOS Routes blocks, so this navigate matches without first transitioning EStep.
      const justImported = (await LayerzStorage.getItem(STORAGE_KEY_RGB_JUST_IMPORTED)) === '1';
      if (justImported) {
        navigate('/onboarding-verifying-rgb-backup');
      } else {
        setStep(EStep.TOS);
        navigate('/onboarding-tos');
      }
    } catch (error) {
      setValidationError('An error occurred');
      setIsLoading(false);
    }
  };

  const onPass1Change = (value: React.ChangeEvent<HTMLInputElement>) => {
    setPass1(value.target.value);
  };

  const onPass2Change = (value: any) => {
    setPass2(value.target.value);
  };

  return (
    <OnboardingShell
      bodyAlign="top"
      footer={
        isLoading ? null : (
          <OnboardingPrimaryButton onClick={handleSavePassword} disabled={!arePasswordsEqual || isLoading} showArrow>
            Set password
          </OnboardingPrimaryButton>
        )
      }
    >
      <h1 className="onboarding-title">Create your password</h1>
      <p className="onboarding-subtitle">Enter password to secure & lock your wallet</p>

      {isLoading ? (
        <div className="onboarding-loading">
          <span className="onboarding-spinner" aria-hidden />
          <span>Loading...</span>
        </div>
      ) : (
        <>
          <div className="onboarding-input-stack">
            <input className="onboarding-input" type="password" name="password" placeholder="Type password" aria-label="Password" onChange={onPass1Change} />
            <input className="onboarding-input" type="password" name="password_repeat" placeholder="Confirm password" aria-label="Confirm password" onChange={onPass2Change} />
          </div>
          {!!validationError && (
            <p className="onboarding-error" role="alert">
              {validationError}
            </p>
          )}
        </>
      )}
    </OnboardingShell>
  );
}
