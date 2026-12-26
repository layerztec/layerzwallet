import { CloudCheck, CloudOff, Loader2, AlertTriangle } from 'lucide-react';
import React, { useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { RgbBackupServerUnreachableError, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { useReachableRgbNetwork } from '@shared/hooks/useAvailableNetworks';
import { useSettings } from '@shared/hooks/useSettings';

import { BackgroundCaller } from '../../modules/background-caller';
import { ThemedText } from '../../components/ThemedText';
import { Button, WideButton } from './DesignSystem';

const TARGET_NEXT = '/onboarding-tos';

// 'restored': the seed already had an RGB wallet somewhere, and it is here now.
type Status = 'probing' | 'failed' | 'restored';

/**
 * Restore-from-seed gate. Sits between password and TOS on the import path,
 * for a user who can reach an RGB network (see `getReachableRgbNetwork`).
 *
 * init() refuses to silently create a fresh RGB wallet when the backup server
 * is unreachable (it would overwrite the real backup with empty state). We
 * surface that *during onboarding*, not on first RGB tap, so a user
 * restoring on a flaky network gets a clear "server unreachable, retry?"
 * before they're dropped into the wallet UI.
 *
 * On Skip the user proceeds to TOS; subsequent RGB inits still fail with
 * the same typed error, so the safety net is never bypassed.
 */
const OnboardingVerifyingRgbBackup: React.FC = () => {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const rgbNetwork = useReachableRgbNetwork();
  const { isSettingsLoaded } = useSettings();
  const [status, setStatus] = useState<Status>('probing');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unreachable' | 'other'>('unreachable');

  const proceed = useCallback(() => {
    // Same race avoidance as the password screen: navigate first, then bump
    // the EStep so the new Routes block is mounted with the URL already at
    // /onboarding-tos.
    navigate(TARGET_NEXT, { replace: true });
    setStep(EStep.TOS);
  }, [navigate, setStep]);

  const probe = useCallback(async () => {
    setStatus('probing');
    setErrorMessage(null);
    // Nothing to check for a user with no RGB network: do not open a wallet.
    if (!rgbNetwork) return proceed();
    try {
      const wallet = await BackgroundCaller.lazyInitWallet(rgbNetwork, 0);
      // The one moment to say it: the same wallet may still be in the browser
      // it came from, and two installs working on it lose assets.
      if (wallet instanceof RgbWallet && wallet.wasMovedHere()) return setStatus('restored');
      proceed();
    } catch (e: any) {
      if (e instanceof RgbBackupServerUnreachableError) {
        setErrorKind('unreachable');
        setErrorMessage('Backup server is unreachable. We can’t verify your RGB backup right now.');
      } else {
        setErrorKind('other');
        setErrorMessage(typeof e?.message === 'string' ? e.message : 'Could not verify your RGB backup.');
      }
      setStatus('failed');
    }
  }, [proceed, rgbNetwork]);

  // Which RGB network there is to check depends on the settings: wait for them.
  useEffect(() => {
    if (isSettingsLoaded) probe();
  }, [probe, isSettingsLoaded]);

  const accent = errorKind === 'unreachable' ? 'rgba(255, 255, 255, 0.9)' : '#ffb86b';

  return (
    <div style={{ textAlign: 'center', paddingTop: 32 }}>
      <div style={{ height: 96, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
        {status === 'probing' ? (
          <Loader2 size={56} className="rgb-verify-spin" color="rgba(255, 255, 255, 0.95)" />
        ) : status === 'restored' ? (
          <CloudCheck size={64} color="rgba(255, 255, 255, 0.9)" />
        ) : errorKind === 'unreachable' ? (
          <CloudOff size={64} color={accent} />
        ) : (
          <AlertTriangle size={64} color={accent} />
        )}
      </div>

      <ThemedText type="headline">{status === 'probing' ? 'Verifying RGB backup…' : status === 'restored' ? 'RGB wallet moved to this browser' : 'Backup not verified'}</ThemedText>

      <p
        style={{
          color: 'rgba(255, 255, 255, 0.75)',
          fontSize: 14,
          lineHeight: '20px',
          padding: '0 16px',
          marginTop: 12,
        }}
      >
        {status === 'probing'
          ? 'Checking that your RGB backup is reachable before we restore your wallet. This is a one-time step.'
          : status === 'restored'
            ? 'This recovery phrase already has an RGB wallet. It was restored here from its cloud backup. If another browser still has it, stop using RGB there: an RGB wallet used in two places at once can lose assets.'
            : (errorMessage ?? 'Unknown error') + ' You can skip RGB for now: it is checked again when you open RGB.'}
      </p>

      {status === 'restored' ? (
        <div style={{ marginTop: 24, padding: '0 16px' }}>
          <WideButton onClick={proceed} data-testid="VerifyingRgbBackup.Continue">
            Continue
          </WideButton>
        </div>
      ) : null}

      {status === 'failed' ? (
        <div style={{ marginTop: 24, padding: '0 16px' }}>
          <WideButton onClick={probe} data-testid="VerifyingRgbBackup.Retry">
            Retry
          </WideButton>
          <div style={{ marginTop: 10 }}>
            <Button onClick={proceed} data-testid="VerifyingRgbBackup.Skip">
              Skip RGB for now
            </Button>
          </div>
        </div>
      ) : null}

      <style>
        {`@keyframes rgb-verify-spin { to { transform: rotate(360deg); } }
          .rgb-verify-spin { animation: rgb-verify-spin 1s linear infinite; transform-origin: center; }`}
      </style>
    </div>
  );
};

export default OnboardingVerifyingRgbBackup;
