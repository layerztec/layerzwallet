/**
 * Restore-from-seed gate. Sits between import-wallet and TOS. init() refuses to silently create a fresh RGB wallet when the backup server is
 * unreachable (it would overwrite the real backup with empty state). We surface that during onboarding, not on first
 * RGB tap. On Skip the user proceeds to TOS; subsequent RGB inits still fail with the same typed error.
 */
import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import Button from '@/components/Button';
import RadialGradientScreen from '@/components/RadialGradientScreen';
import { ThemedText } from '@/components/ThemedText';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { isRgbBackupServerUnreachable, rgbErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { NETWORK_RGB } from '@shared/types/networks';

// 'restored': the seed already had an RGB wallet somewhere, and it is here now.
type ProbeStatus = 'probing' | 'failed' | 'restored';

const TARGET_NEXT = '/onboarding/tos' as const;

export default function VerifyingRgbBackupScreen() {
  const router = useRouter();
  const [status, setStatus] = useState<ProbeStatus>('probing');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unreachable' | 'other'>('unreachable');
  // The check waits for a server. An import is not held by it: after a while the way on is offered next to the spinner.
  const [isSlow, setIsSlow] = useState(false);
  const leftRef = useRef(false);

  const skip = useCallback(() => {
    // Once, and never after this screen is gone: a check that ends after the user went on must not bring them back.
    if (leftRef.current) return;
    leftRef.current = true;
    router.replace(TARGET_NEXT);
  }, [router]);

  const runProbe = useCallback(async () => {
    const slow = setTimeout(() => setIsSlow(true), 15_000);
    try {
      const wallet = await BackgroundExecutor.lazyInitWallet(NETWORK_RGB, 0);
      if (leftRef.current) return;
      // The one moment to say it: the same wallet may still be on the device it came from, and two installs working on it lose assets.
      if (wallet instanceof RgbWallet && wallet.wasMovedHere()) return setStatus('restored');
      skip();
    } catch (e: any) {
      if (leftRef.current) return;
      if (isRgbBackupServerUnreachable(e)) {
        setErrorKind('unreachable');
        setErrorMessage('Backup server is unreachable. We can’t verify your RGB backup right now.');
      } else {
        // E.g. Esplora chain backend timeout, or other init failure. Recoverable: the user may skip; RGB runs the same check again when it is opened.
        setErrorKind('other');
        setErrorMessage(rgbErrorText(e, 'Could not verify your RGB backup.'));
      }
      setStatus('failed');
    } finally {
      clearTimeout(slow);
      setIsSlow(false);
    }
  }, [skip]);

  useEffect(() => {
    leftRef.current = false;
    // Every setState in there runs after an await; the rule cannot see that.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void runProbe();
    return () => {
      leftRef.current = true;
    };
  }, [runProbe]);

  const retry = () => {
    setStatus('probing');
    setErrorMessage(null);
    void runProbe();
  };

  return (
    <RadialGradientScreen network="bitcoin">
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.container}>
        <View style={styles.iconWrap}>
          {status === 'probing' ? (
            <ActivityIndicator size="large" color="rgba(255, 255, 255, 0.95)" />
          ) : status === 'restored' ? (
            <Ionicons name="cloud-done-outline" size={80} color="rgba(255, 255, 255, 0.9)" />
          ) : (
            <Ionicons name={errorKind === 'unreachable' ? 'cloud-offline-outline' : 'warning-outline'} size={80} color={errorKind === 'unreachable' ? 'rgba(255, 255, 255, 0.9)' : '#ffb86b'} />
          )}
        </View>

        <ThemedText style={styles.title}>{status === 'probing' ? 'Verifying RGB backup…' : status === 'restored' ? 'RGB wallet moved to this device' : 'Backup not verified'}</ThemedText>

        <ThemedText style={styles.subtitle}>
          {status === 'probing'
            ? 'Checking that your RGB backup is reachable before we restore your wallet. This is a one-time step.'
            : status === 'restored'
              ? 'This recovery phrase already has an RGB wallet. It was restored here from its cloud backup. If another device still has it, stop using RGB there: an RGB wallet used on two devices at once can lose assets.'
              : (errorMessage ?? 'Unknown error') + ' You can skip RGB for now: it is checked again when you open RGB.'}
        </ThemedText>

        {status === 'restored' && (
          <View style={styles.buttons}>
            <Button title="Continue" onPress={skip} testID="VerifyingRgbBackup.Continue" />
          </View>
        )}

        {(status === 'failed' || isSlow) && (
          <View style={styles.buttons}>
            {status === 'failed' && <Button title="Retry" onPress={retry} testID="VerifyingRgbBackup.Retry" />}
            <Button title="Skip RGB for now" variant="lighter" onPress={skip} testID="VerifyingRgbBackup.Skip" />
          </View>
        )}
      </View>
    </RadialGradientScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 96,
    alignItems: 'center',
  },
  iconWrap: {
    width: 120,
    height: 120,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  title: {
    color: 'white',
    fontSize: 24,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 12,
  },
  subtitle: {
    color: 'rgba(255, 255, 255, 0.75)',
    fontSize: 15,
    textAlign: 'center',
    lineHeight: 22,
  },
  buttons: {
    marginTop: 32,
    width: '100%',
    gap: 12,
  },
});
