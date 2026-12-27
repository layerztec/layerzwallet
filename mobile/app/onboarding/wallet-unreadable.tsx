import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import React, { useContext, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/ThemedText';
import { LayerzStorage } from '@/src/class/layerz-storage';
import { SecureStorage } from '@/src/class/secure-storage';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { wipeAllRgbData } from '@/src/modules/rgb-adapter';
import { reportWalletUnreadable } from '@/src/modules/wallet-unreadable-report';
import { getRouteForStep, isSeedReadableStep } from '@/src/utils/navigationUtils';
import { Colors } from '@shared/constants/Colors';
import { EStep, InitializationContext, resolveInitialStep } from '@shared/hooks/InitializationContext';
import { useSettings } from '@shared/hooks/useSettings';
import { STORAGE_KEY_MNEMONIC } from '@shared/types/IStorage';
import Pressable from '../../components/Pressable';

const STILL_UNREADABLE = 'The wallet still cannot be read. Restart your phone and try again.';

/**
 * Shown instead of onboarding when the device holds wallet data but the seed cannot be read from secure storage.
 */
export default function WalletUnreadableScreen() {
  const router = useRouter();
  const { setStep } = useContext(InitializationContext);
  const { resetToDefaults } = useSettings();
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    reportWalletUnreadable('shown');
  }, []);

  const handleTryAgain = async () => {
    setIsBusy(true);
    setError('');
    try {
      const step = await resolveInitialStep(BackgroundExecutor, LayerzStorage, 'MOBILE');
      if (isSeedReadableStep(step)) {
        reportWalletUnreadable('recovered');
        setStep(step);
        router.replace(getRouteForStep(step));
      } else {
        setError(STILL_UNREADABLE);
      }
    } catch (e) {
      console.error('Error re-reading the wallet:', e);
      setError(STILL_UNREADABLE);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestore = () => {
    router.push('/onboarding/import-wallet');
  };

  const handleStartOver = () => {
    Alert.alert('Erase wallet data?', 'This removes the wallet data stored on this device. Without its recovery phrase that wallet cannot be recovered. This action cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Erase',
        style: 'destructive',
        onPress: async () => {
          setIsBusy(true);
          setError('');
          try {
            // the write to secure storage goes first: when it fails, the wallet data stays and this screen stays
            await SecureStorage.setItem(STORAGE_KEY_MNEMONIC, '');
            await resetToDefaults();
            await BackgroundExecutor.clear();
            await AsyncStorage.clear();
            // The RGB engine keeps its state in files that none of the above touches.
            await wipeAllRgbData();
            setStep(EStep.INTRO);
            router.replace(getRouteForStep(EStep.INTRO));
          } catch (e) {
            console.error('Error erasing wallet data:', e);
            setError('Failed to erase wallet data. Please try again.');
          } finally {
            setIsBusy(false);
          }
        },
      },
    ]);
  };

  return (
    <View style={[styles.container, { backgroundColor: Colors.GlobalDarkBackground }]}>
      <SafeAreaView style={styles.safeAreaView} testID="WalletUnreadableScreen">
        <View style={styles.content}>
          <ThemedText type="title" darkColor={Colors.dark.buttonText} textAlign="center">
            Wallet cannot be read
          </ThemedText>

          <View style={styles.spacer} />

          <ThemedText type="paragraph" darkColor={Colors.dark.text} textAlign="center">
            This device holds data of a wallet, but its recovery phrase cannot be read from secure storage.
          </ThemedText>

          <View style={styles.spacer} />

          <ThemedText type="paragraph" darkColor={Colors.dark.text} textAlign="center">
            Restart your phone and try again. If that does not help, restore the wallet with your recovery phrase.
          </ThemedText>

          {error ? (
            <ThemedText style={styles.errorText} textAlign="center" testID="WalletUnreadableError">
              {error}
            </ThemedText>
          ) : null}
        </View>

        <View style={styles.buttonSection}>
          <Pressable style={[styles.buttonPrimary, isBusy && styles.buttonDisabled]} onPress={handleTryAgain} disabled={isBusy} testID="WalletUnreadableTryAgainButton">
            {isBusy ? (
              <ActivityIndicator size="small" color={Colors.dark.buttonText} />
            ) : (
              <ThemedText type="defaultSemiBold" darkColor={Colors.dark.buttonText}>
                Try again
              </ThemedText>
            )}
          </Pressable>

          <Pressable style={[styles.buttonSecondary, isBusy && styles.buttonDisabled]} onPress={handleRestore} disabled={isBusy} testID="WalletUnreadableRestoreButton">
            <ThemedText type="defaultSemiBold" darkColor={Colors.dark.buttonText}>
              Restore with recovery phrase
            </ThemedText>
          </Pressable>

          <Pressable style={[styles.buttonText, isBusy && styles.buttonDisabled]} onPress={handleStartOver} disabled={isBusy} testID="WalletUnreadableStartOverButton">
            <ThemedText type="defaultSemiBold" darkColor={Colors.dark.text}>
              Erase and start over
            </ThemedText>
          </Pressable>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeAreaView: {
    flex: 1,
    paddingHorizontal: 20,
  },
  content: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  spacer: {
    marginVertical: 10,
  },
  errorText: {
    color: '#FF6B6B',
    fontSize: 14,
    marginTop: 24,
  },
  buttonSection: {
    gap: 12,
    marginHorizontal: 20,
    marginBottom: 16,
  },
  buttonPrimary: {
    backgroundColor: Colors.dark.buttonPrimary,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    height: 56,
  },
  buttonSecondary: {
    backgroundColor: Colors.dark.buttonSecondary,
    borderColor: Colors.dark.buttonBorder,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    height: 56,
  },
  buttonText: {
    justifyContent: 'center',
    alignItems: 'center',
    height: 56,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
});
