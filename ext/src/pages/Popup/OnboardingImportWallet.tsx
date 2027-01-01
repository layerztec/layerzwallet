import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { Scan } from 'lucide-react';
import React, { useContext, useState } from 'react';

import { OnboardingPrimaryButton, OnboardingShell } from '../../components/onboarding/OnboardingShell';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { closeOtherWalletPages } from '../../modules/wallet-pages';
import { LayerzStorage } from '../../class/layerz-storage';
import { STORAGE_KEY_RGB_JUST_IMPORTED } from '@shared/types/IStorage';
import { sanitizeAndValidateMnemonic } from '@shared/modules/wallet-utils';

export default function OnboardingImport() {
  const scanQr = useScanQR();
  const [value, setValue] = useState<string>('');
  const [error, setError] = useState<string>('');
  const { setStep } = useContext(InitializationContext);

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    setValue(event.target.value);
  };

  const handleSaveMnemonicSeed = async () => {
    // Validate and sanitize the mnemonic first
    let sanitizedSeed: string = '';
    try {
      sanitizedSeed = sanitizeAndValidateMnemonic(value);
    } catch (error: any) {
      setError(error.message);
      return;
    }

    await closeOtherWalletPages();
    const response = await BackgroundCaller.saveMnemonic(sanitizedSeed);

    if (!response) {
      setError('Invalid mnemonic seed');
      return;
    } else {
      await BackgroundCaller.setMasterSeed(sanitizedSeed);
      // Marks this onboarding flow as restore-from-seed so the
      // post-password step routes through the VSS reachability gate.
      // chrome.storage-backed, NOT sessionStorage: an MV3 popup gets a fresh
      // sessionStorage every time it opens, and Chrome closes the popup on any
      // focus loss — the flag must survive that or the gate silently skips.
      await LayerzStorage.setItem(STORAGE_KEY_RGB_JUST_IMPORTED, '1');
      setStep(EStep.PASSWORD);
    }
  };

  return (
    <OnboardingShell
      bodyAlign="top"
      footer={
        <OnboardingPrimaryButton onClick={handleSaveMnemonicSeed} showArrow>
          Import
        </OnboardingPrimaryButton>
      }
    >
      <h1 className="onboarding-title onboarding-title--sm">Import your wallet</h1>
      <p className="onboarding-subtitle">Enter your secret recovery phrase or private key to import your wallet.</p>

      <div className="onboarding-field">
        <textarea className="onboarding-textarea lz-scroll" name="textValue" onChange={handleChange} value={value} rows={6} placeholder="Type your secret recovery phrase" />
        <div className="onboarding-field__tools">
          <button
            type="button"
            className="lz-header-action"
            aria-label="Scan QR code"
            onClick={async () => {
              const scanned = await scanQr();
              if (scanned) {
                setValue(scanned);
              }
            }}
          >
            <Scan size={20} />
          </button>
        </div>
      </div>

      {error ? (
        <p className="onboarding-error" role="alert">
          {error}
        </p>
      ) : null}
    </OnboardingShell>
  );
}
