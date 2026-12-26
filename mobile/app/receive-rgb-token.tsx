import { Ionicons } from '@expo/vector-icons';
import BigNumber from 'bignumber.js';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Share, StyleSheet, TextInput, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';

import Button from '@/components/Button';
import Pressable from '@/components/Pressable';
import RadialGradientScreen from '@/components/RadialGradientScreen';
import RgbBackupBanner from '@/components/RgbBackupBanner';
import ScreenHeader from '@/components/navigation/ScreenHeader';
import { ThemedText } from '@/components/ThemedText';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { rgbErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { detectRgbIncoming, RgbBalanceSnapshot, RgbIncoming, snapshotRgbBalances } from '@shared/modules/rgb-incoming';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRefreshRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';
import { useNetworkFromLink } from '@shared/hooks/useAvailableNetworks';
import { rgbReceiveParamsFromForm } from '@shared/modules/rgb-receive-params';
import { NETWORK_RGB, NETWORK_RGB_TESTNET, Networks } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';

type ReceiveResult = {
  invoice: string;
  expirationTimestamp: number | null;
};

const ANY_ASSET = '__any__';

/** Set when the screen is opened for one asset from another layer (USDT). */
export type ReceiveRgbTokenProps = { network?: string; assetId?: string };

export default function ReceiveRgbTokenScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<ReceiveRgbTokenProps>();
  const { network: contextNetwork } = useContext(NetworkContext);
  // Any screen can be opened by a link into the app: an RGB network the user
  // cannot reach is not taken from one.
  const network = useNetworkFromLink(params.network) ?? contextNetwork;
  const presetAssetId = params.assetId;
  const { accountNumber } = useContext(AccountNumberContext);
  const refreshBackupStatus = useRefreshRgbBackupStatus();

  const [knownAssets, setKnownAssets] = useState<CachedTokenInfo[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string>(ANY_ASSET);
  const [amountStr, setAmountStr] = useState('');

  const [showOptions, setShowOptions] = useState(false);
  // Starts true: the screen opens straight into making a request.
  const [isGenerating, setIsGenerating] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const [isCopied, setIsCopied] = useState(false);

  const [received, setReceived] = useState<RgbIncoming | null>(null);
  const initialBalancesRef = useRef<RgbBalanceSnapshot | null>(null);
  const pollTimerRef = useRef<NodeJS.Timeout | number | null>(null);

  // Cache the wallet's known token list for the asset dropdown. RGB asset
  // discovery already happens via `prepareWallet` + ongoing `fetchTokenBalances`
  // so this is just reading the current snapshot.
  useEffect(() => {
    if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) return;
    let cancelled = false;
    (async () => {
      try {
        const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
        if (cancelled || !(wallet instanceof RgbWallet)) return;
        await wallet.fetchTokenBalances();
        if (cancelled) return;
        setKnownAssets(wallet.getTokenBalances());
      } catch (e) {
        console.warn('failed to load asset list:', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [network, accountNumber]);

  // Snapshot current balances right after we've generated an invoice, then
  // poll every 4s for an increase. First detected delta wins and gets the
  // card; polling goes on until that transfer has its confirmation.
  useEffect(() => {
    if (!result) return;
    if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) return;
    let cancelled = false;
    (async () => {
      const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
      if (cancelled || !(wallet instanceof RgbWallet)) return;
      await wallet.fetchTokenBalances();
      if (cancelled) return;
      initialBalancesRef.current = snapshotRgbBalances(wallet.getTokenBalances());

      // Stays on after the transfer shows up: it is "incoming" until its
      // confirmation, and the card turns to "received" when that comes.
      let shown: RgbIncoming | undefined;
      const tick = async () => {
        const w = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
        if (cancelled || !(w instanceof RgbWallet)) return;
        await w.fetchTokenBalances();
        if (cancelled || !initialBalancesRef.current) return;
        const next = detectRgbIncoming(initialBalancesRef.current, w.getTokenBalances(), shown);
        if (!next || next === shown) return;
        shown = next;
        setReceived(next);
        if (next.confirmed && pollTimerRef.current) {
          clearInterval(pollTimerRef.current as number);
          pollTimerRef.current = null;
        }
      };
      pollTimerRef.current = setInterval(tick, 4_000);
    })();
    return () => {
      cancelled = true;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current as number);
      pollTimerRef.current = null;
    };
  }, [result, network, accountNumber]);

  // Receive opens on a ready QR code: a request for any asset and any amount
  // is made right away, and the options below it are only for narrowing it.
  // A request is for one payment; one that is still open is shown again.
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current || (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET)) return;
    startedRef.current = true;
    // No cancel-on-cleanup here: the ref lets this run once, so a cleanup
    // that dropped the result would leave the screen loading for good.
    (async () => {
      try {
        const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
        if (!(wallet instanceof RgbWallet)) throw new Error('Wallet is not an RgbWallet');
        // A request can name only an asset the wallet already knows. Before
        // the first receive it does not know the preset one, so the request
        // stays open to any asset.
        let assetId: string | undefined;
        if (presetAssetId) {
          await wallet.ensureTokenBalancesLoaded();
          if (wallet.getTokenBalances().some((t) => t.id === presetAssetId)) assetId = presetAssetId;
        }
        if (assetId) setSelectedAssetId(assetId);
        const r = await wallet.requestReceive(assetId ? { assetId } : {});
        setResult({ invoice: r.invoice, expirationTimestamp: r.expirationTimestamp });
      } catch (e: any) {
        console.warn('requestReceive failed:', e);
        setError(rgbErrorText(e, 'Could not create a payment request'));
      } finally {
        setIsGenerating(false);
        refreshBackupStatus();
      }
    })();
  }, [network, accountNumber, presetAssetId, refreshBackupStatus]);

  if (network !== NETWORK_RGB && network !== NETWORK_RGB_TESTNET) {
    return (
      <RadialGradientScreen network={network}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader title="Receive" />
        <View style={styles.body}>
          <ThemedText style={styles.error}>Switch to an RGB network to receive assets.</ThemedText>
        </View>
      </RadialGradientScreen>
    );
  }

  // With the form: a request for what it says. Without: one for any asset and any amount.
  const generate = async (form?: { amount: string; assetId: string | null }) => {
    setError(null);
    setIsGenerating(true);
    try {
      const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
      if (!(wallet instanceof RgbWallet)) throw new Error('Wallet is not an RgbWallet');
      const built = form ? await rgbReceiveParamsFromForm(wallet, form) : { params: {} };
      // The list the amount was read against, so that an answer which asks to choose an asset comes with the choice.
      if ('shown' in built && built.shown) {
        setKnownAssets(built.shown.assets);
        setSelectedAssetId(built.shown.assetId ?? ANY_ASSET);
      }
      if ('error' in built) return setError(built.error);
      const r = await wallet.requestReceive(built.params);
      setResult({ invoice: r.invoice, expirationTimestamp: r.expirationTimestamp });
    } catch (e: any) {
      console.warn('requestReceive failed:', e);
      setError(rgbErrorText(e, 'Could not create a payment request'));
    } finally {
      setIsGenerating(false);
      refreshBackupStatus();
    }
  };

  const applyOptions = () => void generate({ amount: amountStr, assetId: selectedAssetId === ANY_ASSET ? null : selectedAssetId });

  const copyInvoice = async () => {
    if (!result) return;
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await Clipboard.setStringAsync(result.invoice);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const shareInvoice = async () => {
    if (!result) return;
    try {
      await Share.share({ message: result.invoice });
    } catch {
      /* user cancelled */
    }
  };

  // Shown when polling detects an incoming asset: "Incoming" while it waits
  // for its confirmation (it cannot be spent yet), "Received" after.
  if (received) {
    const display = formatTokenAmount(received.delta, received.decimals);
    return (
      <RadialGradientScreen network={network}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader title={received.confirmed ? 'Received' : 'Incoming'} />
        <View style={styles.body}>
          <View style={styles.successCard} testID={received.confirmed ? 'rgb-received-confirmed' : 'rgb-received-pending'}>
            <Ionicons name={received.confirmed ? 'checkmark-circle' : 'time-outline'} size={64} color={received.confirmed ? '#4CAF50' : '#FFCC00'} style={styles.successIcon} />
            <ThemedText style={styles.successTitle}>
              +{display} {received.symbol}
            </ThemedText>
            <ThemedText style={styles.successSubtitle}>{received.name}</ThemedText>
            {!received.confirmed && <ThemedText style={styles.successSubtitle}>Waiting for one confirmation, about 10 minutes. You can spend it after that.</ThemedText>}
          </View>
          <Button title="Done" onPress={() => router.back()} />
        </View>
      </RadialGradientScreen>
    );
  }

  const selectedAsset = selectedAssetId === ANY_ASSET ? (knownAssets.length === 1 ? knownAssets[0] : undefined) : knownAssets.find((asset) => asset.id === selectedAssetId);

  return (
    <RadialGradientScreen network={network}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader title="Receive" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {/* A request is shown also when its backup did not go through (the
              backup server can be down). It must not be shown without saying so.
              Once the notice has reopened the wallet or replaced it with its
              cloud copy, the request on screen may be unknown to it, and an
              error from before is over: ask the wallet again, for what the form shows. */}
          <RgbBackupBanner
            network={network}
            onRecovered={() => {
              setResult(null);
              applyOptions();
            }}
          />
          {result ? (
            <>
              <View style={styles.qrContainer}>
                <QRCode value={result.invoice} size={280} backgroundColor="#ffffff" color="black" />
              </View>

              <Pressable onPress={copyInvoice} style={styles.invoicePressable} testID="ReceiveRgb.Invoice">
                <ThemedText style={styles.invoiceText} numberOfLines={2} ellipsizeMode="middle">
                  {result.invoice}
                </ThemedText>
                <ThemedText style={styles.copyHint}>{isCopied ? 'Copied ✓' : 'Tap to copy'}</ThemedText>
              </Pressable>

              <ThemedText style={styles.helpText}>
                Show this code to the sender or share the request. It works for one payment{result.expirationTimestamp ? ` and expires ${formatExpiry(result.expirationTimestamp)}` : ''}.
              </ThemedText>
            </>
          ) : isGenerating ? (
            <View style={styles.qrPlaceholder}>
              <ActivityIndicator color="rgba(255,255,255,0.7)" />
              <ThemedText style={styles.helpText}>Preparing your payment request…</ThemedText>
            </View>
          ) : null}

          {error && (
            <ThemedText style={[styles.error, styles.spaced]} testID="ReceiveRgb.Error">
              {error}
            </ThemedText>
          )}

          <View style={styles.buttonStack}>
            {result ? <Button title="Share" variant="lighter" onPress={shareInvoice} testID="ReceiveRgb.Share" /> : null}
            {!result && !isGenerating ? <Button title="Try again" onPress={() => generate()} testID="ReceiveRgb.Retry" /> : null}
            {result && !showOptions ? <Button title="Set amount" variant="lighter" onPress={() => setShowOptions(true)} testID="ReceiveRgb.Options" /> : null}
          </View>

          {result && showOptions ? (
            <View style={styles.spaced}>
              {knownAssets.length > 1 ? (
                <>
                  <ThemedText style={styles.label}>Asset</ThemedText>
                  <View style={styles.assetChips}>
                    <AssetChip label="Any" selected={selectedAssetId === ANY_ASSET} onPress={() => setSelectedAssetId(ANY_ASSET)} testID="ReceiveRgb.AssetAny" />
                    {knownAssets.map((a) => (
                      <AssetChip key={a.id} label={a.symbol || a.name} selected={selectedAssetId === a.id} onPress={() => setSelectedAssetId(a.id)} testID={`ReceiveRgb.Asset.${a.id}`} />
                    ))}
                  </View>
                </>
              ) : null}

              <ThemedText style={[styles.label, styles.spaced]}>Amount{selectedAsset ? ` (${selectedAsset.symbol || selectedAsset.name})` : ''}</ThemedText>
              <TextInput
                style={styles.input}
                value={amountStr}
                onChangeText={(t) => setAmountStr(t.replace(/[^0-9.,]/g, ''))}
                placeholder="Any amount"
                placeholderTextColor="rgba(255,255,255,0.4)"
                keyboardType="decimal-pad"
                testID="ReceiveRgb.Amount"
              />

              <View style={styles.buttonStack}>
                <Button title="Update request" onPress={applyOptions} loading={isGenerating} disabled={isGenerating} testID="ReceiveRgb.Submit" />
              </View>
            </View>
          ) : null}

          {result ? (
            <View style={styles.buttonStack}>
              <Button title="Done" onPress={() => router.back()} testID="ReceiveRgb.Done" />
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </RadialGradientScreen>
  );
}

function AssetChip({ label, selected, onPress, testID }: { label: string; selected: boolean; onPress: () => void; testID?: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]} testID={testID}>
      <ThemedText style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</ThemedText>
    </Pressable>
  );
}

function formatTokenAmount(deltaBase: string, decimals: number): string {
  if (decimals <= 0) return deltaBase;
  return new BigNumber(deltaBase).dividedBy(new BigNumber(10).pow(decimals)).toString(10);
}

function formatExpiry(unix: number): string {
  const ms = unix * 1000;
  const diff = ms - Date.now();
  if (diff < 0) return 'expired';
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `in ${hrs}h`;
  const days = Math.round(hrs / 24);
  return `in ${days}d`;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 32,
  },
  label: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    fontWeight: '500',
    marginBottom: 8,
  },
  spaced: { marginTop: 16 },
  input: {
    height: 48,
    borderRadius: 12,
    paddingHorizontal: 16,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    color: 'white',
    fontSize: 16,
  },
  error: {
    color: '#ff8a8a',
    fontSize: 13,
  },
  buttonStack: {
    marginTop: 32,
    gap: 12,
  },
  assetChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    backgroundColor: 'rgba(255,255,255,0.04)',
  },
  chipSelected: {
    backgroundColor: 'rgba(255,255,255,0.25)',
    borderColor: 'rgba(255,255,255,0.6)',
  },
  chipText: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 14,
  },
  chipTextSelected: {
    color: 'white',
    fontWeight: '600',
  },
  qrPlaceholder: {
    height: 312,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrContainer: {
    backgroundColor: '#fff',
    padding: 16,
    borderRadius: 16,
    alignSelf: 'center',
    marginBottom: 16,
  },
  invoicePressable: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  invoiceText: {
    color: 'white',
    fontSize: 12,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }),
  },
  copyHint: {
    marginTop: 8,
    color: 'rgba(255,255,255,0.6)',
    fontSize: 12,
  },
  helpText: {
    marginTop: 16,
    color: 'rgba(255,255,255,0.65)',
    fontSize: 13,
    lineHeight: 18,
  },
  successCard: {
    alignItems: 'center',
    paddingVertical: 32,
  },
  successIcon: {
    marginBottom: 16,
  },
  successTitle: {
    color: 'white',
    fontSize: 28,
    // ThemedText defaults to the paragraph style's lineHeight: 24, which
    // clips 28px glyphs top and bottom — always pair an enlarged fontSize
    // with its own lineHeight.
    lineHeight: 36,
    fontWeight: '700',
    marginBottom: 4,
  },
  successSubtitle: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 14,
    textAlign: 'center',
  },
});
