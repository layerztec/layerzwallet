import React, { useContext, useState } from 'react';
import { useNavigate } from 'react-router';

import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { useReachableRgbNetwork } from '@shared/hooks/useAvailableNetworks';
import { ThemedText } from '../../components/ThemedText';
import { BackgroundCaller } from '../../modules/background-caller';
import { LayerzStorage } from '../../class/layerz-storage';
import { STORAGE_KEY_RGB_JUST_IMPORTED } from '@shared/types/IStorage';
import { Button, Input } from './DesignSystem';

export default function OnboardingCreatePassword() {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const rgbNetwork = useReachableRgbNetwork();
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
      await BackgroundCaller.encryptMnemonic(pass1);
      // On the import path a user who can reach RGB passes a one-time check
      // of the RGB backup before the wallet opens. Create-wallet skips it (no
      // backup to restore from), and so does a user with no RGB network: the
      // check opens the RGB wallet, which nobody asked for there.
      // Flag is set in OnboardingImportWallet.
      // The gate route is registered in BOTH EStep.PASSWORD and EStep.TOS
      // Routes blocks so this navigate matches without first transitioning
      // EStep — the gate itself bumps EStep to TOS when it proceeds.
      const justImported = (await LayerzStorage.getItem(STORAGE_KEY_RGB_JUST_IMPORTED)) === '1';
      // One-shot: clear so a later re-onboarding doesn't inherit the flag.
      if (justImported) await LayerzStorage.setItem(STORAGE_KEY_RGB_JUST_IMPORTED, '');
      if (justImported && rgbNetwork) {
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
    console.log(value.target.value);
    setPass1(value.target.value);
  };

  const onPass2Change = (value: any) => {
    console.log(value.target.value);
    setPass2(value.target.value);
  };

  return (
    <div>
      <ThemedText type="headline">Create your password</ThemedText>
      <ThemedText type="paragraph">Enter password to secure & lock your wallet</ThemedText>
      <br />

      {isLoading ? (
        <div>
          <ThemedText>Loading...</ThemedText>
        </div>
      ) : (
        <div>
          <Input type="password" name="password" placeholder="Type password" onChange={onPass1Change} />
          <Input type="password" name="password_repeat" placeholder="Confirm password" onChange={onPass2Change} />
          {!!validationError && (
            <div>
              <ThemedText style={{ color: 'red' }}>{validationError}</ThemedText>
            </div>
          )}
          <br />
          <br />
          <Button onClick={handleSavePassword} disabled={!arePasswordsEqual || isLoading}>
            <ThemedText>Set password</ThemedText>
          </Button>
        </div>
      )}
    </div>
  );
}
