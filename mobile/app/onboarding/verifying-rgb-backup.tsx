/**
 * Restore-from-seed gate. Sits between import-wallet and TOS, for a user who
 * can reach an RGB network (see `getReachableRgbNetwork`).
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
import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import Button from '@/components/Button';
import RadialGradientScreen from '@/components/RadialGradientScreen';
import { ThemedText } from '@/components/ThemedText';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { RgbBackupServerUnreachableError, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { useReachableRgbNetwork } from '@shared/hooks/useAvailableNetworks';
import { useSettings } from '@shared/hooks/useSettings';

// 'restored': the seed already had an RGB wallet somewhere, and it is here now.
type ProbeStatus = 'probing' | 'failed' | 'restored';

const TARGET_NEXT = '/onboarding/tos' as const;

export default function VerifyingRgbBackupScreen() {
  const router = useRouter();
  const rgbNetwork = useReachableRgbNetwork();
  const { isSettingsLoaded } = useSettings();
  const [status, setStatus] = useState<ProbeStatus>('probing');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unreachable' | 'other'>('unreachable');

  const runProbe = useCallback(async () => {
    // Nothing to check for a user with no RGB network: do not open a wallet.
    if (!rgbNetwork) return router.replace(TARGET_NEXT);
    try {
      const wallet = await BackgroundExecutor.lazyInitWallet(rgbNetwork, 0);
      // The one moment to say it: the same wallet may still be on the device
      // it came from, and two installs working on it lose assets.
      if (wallet instanceof RgbWallet && wallet.wasMovedHere()) return setStatus('restored');
      router.replace(TARGET_NEXT);
    } catch (e: any) {
      if (e instanceof RgbBackupServerUnreachableError) {
        setErrorKind('unreachable');
        setErrorMessage('Backup server is unreachable. We can’t verify your RGB backup right now.');
      } else {
        // E.g. Esplora chain backend timeout, or other init failure. Treat as
        // recoverable: let the user skip into the rest of the app; RGB runs
        // the same check again when it is opened.
        setErrorKind('other');
        setErrorMessage(typeof e?.message === 'string' ? e.message : 'Could not verify your RGB backup.');
      }
      setStatus('failed');
    }
  }, [router, rgbNetwork]);

  // The state starts as 'probing', so the first run needs no reset. Which RGB
  // network there is to check depends on the settings: wait for them.
  useEffect(() => {
    if (!isSettingsLoaded) return;
    // Every setState in there runs after an await; the rule cannot see that.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void runProbe();
  }, [runProbe, isSettingsLoaded]);

  const retry = () => {
    setStatus('probing');
    setErrorMessage(null);
    void runProbe();
  };

  const skip = () => router.replace(TARGET_NEXT);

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

        {status === 'failed' && (
          <View style={styles.buttons}>
            <Button title="Retry" onPress={retry} testID="VerifyingRgbBackup.Retry" />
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
