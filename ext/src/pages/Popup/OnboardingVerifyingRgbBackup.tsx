import { CloudCheck, CloudOff, Loader2, AlertTriangle } from 'lucide-react';
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { isRgbBackupServerUnreachable, rgbErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { NETWORK_RGB } from '@shared/types/networks';

import { BackgroundCaller } from '../../modules/background-caller';
import { ThemedText } from '../../components/ThemedText';
import { Button, WideButton } from './DesignSystem';

// 'restored': the seed already had an RGB wallet somewhere, and it is here now.
type Status = 'probing' | 'failed' | 'restored';

/**
 * Restore-from-seed gate. Sits between password and TOS on the import path. init() refuses to silently create a fresh RGB wallet when the backup server is
 * unreachable (it would overwrite the real backup with empty state). We surface that during onboarding, not on first
 * RGB tap. On Skip the user proceeds to TOS; subsequent RGB inits still fail with the same typed error.
 */
const OnboardingVerifyingRgbBackup: React.FC = () => {
  const navigate = useNavigate();
  const { setStep } = useContext(InitializationContext);
  const [status, setStatus] = useState<Status>('probing');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unreachable' | 'other'>('unreachable');
  // The check waits for a server. An import is not held by it: after a while the way on is offered next to the spinner.
  const [isSlow, setIsSlow] = useState(false);
  const leftRef = useRef(false);

  const proceed = useCallback(() => {
    // Once, and never after this screen is gone: a check that ends after the user went on must not bring them back.
    if (leftRef.current) return;
    leftRef.current = true;
    // Navigate first, then bump the EStep, so the new Routes block is mounted with the URL already at /onboarding-tos.
    navigate('/onboarding-tos', { replace: true });
    setStep(EStep.TOS);
  }, [navigate, setStep]);

  const probe = useCallback(async () => {
    setStatus('probing');
    setErrorMessage(null);
    const slow = setTimeout(() => setIsSlow(true), 15_000);
    try {
      const wallet = await BackgroundCaller.lazyInitWallet(NETWORK_RGB, 0);
      if (leftRef.current) return;
      // The one moment to say it: the same wallet may still be in the browser it came from, and two installs working on it lose assets.
      if (wallet instanceof RgbWallet && wallet.wasMovedHere()) return setStatus('restored');
      proceed();
    } catch (e: any) {
      if (leftRef.current) return;
      if (isRgbBackupServerUnreachable(e)) {
        setErrorKind('unreachable');
        setErrorMessage('Backup server is unreachable. We can’t verify your RGB backup right now.');
      } else {
        setErrorKind('other');
        setErrorMessage(rgbErrorText(e, 'Could not verify your RGB backup.'));
      }
      setStatus('failed');
    } finally {
      clearTimeout(slow);
      setIsSlow(false);
    }
  }, [proceed]);

  useEffect(() => {
    leftRef.current = false;
    probe();
    return () => {
      leftRef.current = true;
    };
  }, [probe]);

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

      {status === 'failed' || isSlow ? (
        <div style={{ marginTop: 24, padding: '0 16px' }}>
          {status === 'failed' ? (
            <WideButton onClick={probe} data-testid="VerifyingRgbBackup.Retry">
              Retry
            </WideButton>
          ) : null}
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
