import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import Pressable from '@/components/Pressable';
import SectionContainer from '@/components/SectionContainer';
import { ThemedText } from '@/components/ThemedText';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { rgbBackupErrorText, rgbErrorText } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';
import { Networks } from '@shared/types/networks';

// Keeps the banner persistent until the user retries or a fresh mutation
// succeeds (see .agents/rgb.md).

/**
 * `network`: for a screen that shows another RGB network than the selected one (receiving USDT from the USDT layer).
 * `onRecovered`: called after the notice has reopened or restored the wallet, for a screen that holds an error from before.
 */
const RgbBackupBanner: React.FC<{ network?: Networks; onRecovered?: () => void }> = ({ network: shown, onRecovered }) => {
  const { network: selected } = React.useContext(NetworkContext);
  const network = shown ?? selected;
  const { accountNumber } = React.useContext(AccountNumberContext);
  const { status, pendingCount, lastError, retry, restoreFromCloud, openError, reopen } = useRgbBackupStatus(network, accountNumber, BackgroundExecutor);
  const [isRetrying, setIsRetrying] = useState(false);

  // The wallet did not open at all: there is no backup state to show, only why.
  const isClosed = openError !== null;
  if (status === 'synced' && !isClosed) return null;

  const isFailed = status === 'failed';
  // No cloud backup on this network (mainnet has no VSS server yet; see
  // modules/rgb-adapter.ts). Retrying is pointless, so the banner points at
  // the one real safety net: the manually exported backup file.
  const isUnavailable = isFailed && lastError?.kind === 'unavailable';
  // The cloud copy is another install's (same seed on another device): the
  // wallet refuses to change state until this one takes that copy.
  const isConflict = isFailed && lastError?.kind === 'conflict';
  const title = isClosed ? 'The RGB wallet is not open' : isConflict ? 'RGB is paused on this device' : isUnavailable ? 'No cloud backup yet' : isFailed ? 'Backup failed' : 'Backup pending';
  const detail = isClosed
    ? `${openError} Tap to try again.`
    : isConflict
      ? 'The cloud backup of this RGB wallet no longer matches this device, usually because the wallet was used on another one. RGB is paused here to protect your assets. Tap to restore from the cloud backup.'
      : isUnavailable
        ? 'RGB assets cannot be restored from the recovery phrase alone. Export an RGB backup file in Settings → Tools after every receive or send, and keep it with your recovery phrase.'
        : isFailed
          ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} not yet saved to backup. Tap to retry — until then, recovery on a new device may be missing recent activity.`
          : `${pendingCount} change${pendingCount === 1 ? ' is' : 's are'} syncing to backup. Usually clears within seconds.`;

  const restore = async () => {
    setIsRetrying(true);
    try {
      await restoreFromCloud();
      onRecovered?.();
    } catch (e: any) {
      Alert.alert('Restore failed', `${rgbErrorText(e, 'Unknown error.')}\n\nThe RGB wallet on this device was not changed.`);
    } finally {
      setIsRetrying(false);
    }
  };

  const handlePress = async () => {
    if (isRetrying) return;
    if (isClosed) {
      setIsRetrying(true);
      try {
        await reopen();
        onRecovered?.();
      } finally {
        setIsRetrying(false);
      }
      return;
    }
    if (isConflict) {
      Alert.alert(
        'Restore from cloud backup?',
        'This replaces the RGB wallet on this device with the cloud backup. Anything this device did after the two copies parted is lost. Use an RGB wallet on one device at a time.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Restore', style: 'destructive', onPress: () => void restore() },
        ]
      );
      return;
    }
    if (isUnavailable) {
      Alert.alert(
        'No cloud backup yet',
        'This build has no cloud backup service. To restore RGB assets on another device you need both your recovery phrase and an RGB backup file (Settings → Tools → Export RGB Backup File). Export a new file after every receive or send.'
      );
      return;
    }
    setIsRetrying(true);
    try {
      const ok = await retry();
      if (!ok) {
        Alert.alert('Backup retry failed', rgbBackupErrorText(lastError));
      }
    } catch (e: any) {
      Alert.alert('Backup retry failed', rgbErrorText(e, 'Unknown error.'));
    } finally {
      setIsRetrying(false);
    }
  };

  return (
    <Pressable onPress={handlePress} activeOpacity={0.8} disabled={isRetrying} testID={isClosed ? 'RgbWalletClosed' : 'RgbBackupBanner'}>
      <SectionContainer contentStyle={styles.content}>
        <View style={styles.header}>
          <View style={styles.icon}>
            {isRetrying ? (
              <ActivityIndicator color="rgba(255, 255, 255, 0.9)" />
            ) : (
              <Ionicons name={isFailed || isClosed ? 'warning-outline' : 'cloud-upload-outline'} size={24} color={isFailed || isClosed ? '#ffb86b' : 'rgba(255, 255, 255, 0.9)'} />
            )}
          </View>
          <ThemedText style={styles.title}>{title}</ThemedText>
        </View>
        <View style={styles.textRow}>
          <ThemedText style={styles.text}>{detail}</ThemedText>
        </View>
      </SectionContainer>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  content: {
    paddingTop: 12,
    paddingRight: 16,
    paddingBottom: 12,
    paddingLeft: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 8,
  },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 15,
    color: 'white',
    fontWeight: '600',
    flex: 1,
  },
  textRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingLeft: 10,
  },
  text: {
    fontSize: 13,
    color: 'rgba(255, 255, 255, 0.8)',
    fontWeight: '400',
    flex: 1,
  },
});

export default RgbBackupBanner;
