import { Ionicons } from '@expo/vector-icons';
import BigNumber from 'bignumber.js';
import * as bip21 from 'bip21';
import { Stack, useRouter } from 'expo-router';
import React, { useCallback, useContext, useRef, useState } from 'react';
import { StyleSheet, TextInput, TextInputInstance, View } from 'react-native';
import Pressable from '../../components/Pressable';

import RadialGradientScreen from '@/components/RadialGradientScreen';
import ScreenSendHeader from '@/components/navigation/ScreenSendHeader';
import { ThemedText } from '@/components/ThemedText';
import TokensView from '@/components/TokensView';
import { overlayBackgroundDeeper } from '@shared/constants/Colors';
import { ScanQrContext } from '@/src/hooks/ScanQrContext';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { rgbErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { getIsAccountBased, getIsEVM, getTickerByNetwork } from '@shared/models/network-getters';
import { isRgbRequest, planRgbSend, RGB_ASSET_NEEDS_REQUEST } from '@shared/modules/rgb-send-request';
import { validateAddress } from '@shared/modules/wallet-utils';
import { isRgbNetwork, NETWORK_BITCOIN, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';
import { useSendFlow } from './_layout';

const SendAddress: React.FC = () => {
  const { scanQr } = useContext(ScanQrContext);
  const router = useRouter();
  const { accountNumber } = useContext(AccountNumberContext);
  const { network, address: contextAddress, setAddress: setContextAddress, token, setToken, setAmount, setDenomination, setMemo } = useSendFlow();

  const [localAddress, setLocalAddress] = useState(contextAddress);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const inputRef = useRef<TextInputInstance>(null);
  // Reading an RGB request takes a while: a second tap meanwhile would open the next screen twice.
  const isContinuing = useRef(false);

  const isRgb = isRgbNetwork(network);

  const handleScanQR = useCallback(async () => {
    const scanned = await scanQr();
    if (scanned) {
      try {
        const decoded = bip21.decode(scanned);
        if (decoded?.address) {
          setLocalAddress(decoded.address);
        }
        if (decoded?.options?.amount) {
          setAmount(String(decoded.options.amount));
        }
      } catch {
        setLocalAddress(scanned);
      }
    }
  }, [scanQr, setAmount]);

  const handleContinue = async () => {
    if (isContinuing.current) return;
    if (!localAddress.trim()) {
      setErrorMessage('Please enter a recipient address');
      return;
    }

    setErrorMessage('');

    isContinuing.current = true;
    try {
      // A pasted request often comes with a space or a line break around it, and the engine takes neither.
      const entered = isRgb ? localAddress.trim() : localAddress;
      if (!validateAddress(network, entered)) {
        throw new Error('Invalid address');
      }
      const isRequest = isRgb && isRgbRequest(entered);
      // An asset is chosen, and a bitcoin address cannot receive one: going on would hand the address to the asset transfer.
      if (isRgb && token && !isRequest) {
        throw new Error(`${RGB_ASSET_NEEDS_REQUEST} To send bitcoin, tap the selected asset again to clear it.`);
      }
      setContextAddress(entered);

      // A request can name the asset, the amount, both or neither (our own Receive screen leaves both open by default).
      // What it settles is not asked again; a request is never routed to the plain bitcoin send.
      if (isRequest) {
        const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
        if (!(wallet instanceof RgbWallet)) {
          throw new Error('The RGB wallet is not available.');
        }
        const decoded = await wallet.decodeInvoice(entered);
        if (!decoded) {
          throw new Error('Could not decode this RGB invoice. Check it and try again.');
        }
        // Balances from the wallet itself: the list on this screen can be a refresh behind.
        await wallet.fetchTokenBalances();
        const plan = planRgbSend(decoded, wallet.getTokenBalances(), token);
        if (plan.kind === 'refused') {
          throw new Error(plan.reason);
        }
        if (plan.kind === 'pick') {
          throw new Error('This request does not name an asset. Tap the asset you want to send in the list below, then press Next again.');
        }
        setToken(plan.token.id);
        if (plan.amountBase === undefined) {
          // The amount is the sender's: ask for it, in the asset's units.
          router.push('/send/send-amount-acc');
          return;
        }
        setAmount(new BigNumber(plan.amountBase.toString()).shiftedBy(-plan.token.decimals).toFixed());
        router.push('/send/send-confirm');
        return;
      }

      if (getIsEVM(network)) {
        router.push('/send/send-amount-evm');
      } else if (getIsAccountBased(network)) {
        router.push('/send/send-amount-acc');
      } else if (network === NETWORK_BITCOIN) {
        router.push('/send/send-amount-btc');
      } else if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) {
        router.push('/send/send-amount-liquid');
      } else {
        throw new Error('Invalid network');
      }
    } catch (error: any) {
      setErrorMessage(isRgb ? rgbErrorText(error, 'Failed to validate address') : error.message || 'Failed to validate address');
    } finally {
      isContinuing.current = false;
    }
  };

  const handleInputWrapperPress = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  const handleTokenPress = useCallback(
    (clickedToken: CachedTokenInfo) => {
      setToken(token === clickedToken.id ? undefined : clickedToken.id);
      setAmount('');
      setDenomination('Native');
      setMemo('');
    },
    [token, setToken, setAmount, setDenomination, setMemo]
  );

  return (
    <RadialGradientScreen network={network} scroll={true}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenSendHeader network={network} title={`Send ${getTickerByNetwork(network)}`} />

      <View style={styles.container}>
        <View style={styles.inputSection}>
          <View style={styles.inputContainer}>
            <Pressable style={styles.inputWrapper} onPress={handleInputWrapperPress} activeOpacity={1} testID="send-address-input">
              <ThemedText style={styles.inputLabel}>To</ThemedText>
              <TextInput
                ref={inputRef}
                style={styles.input}
                placeholder="Enter address"
                placeholderTextColor="rgba(255, 255, 255, 0.8)"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setLocalAddress}
                value={localAddress}
              />
            </Pressable>
            <Pressable style={styles.scanButton} onPress={handleScanQR}>
              <Ionicons name="scan-outline" size={24} color="rgba(255, 255, 255, 0.8)" />
            </Pressable>
          </View>

          {errorMessage && (
            <View style={styles.errorContainer}>
              <Ionicons name="close" size={16} color="white" />
              <ThemedText style={styles.errorText}>{errorMessage}</ThemedText>
            </View>
          )}
        </View>

        <TokensView onTokenPress={handleTokenPress} selectedToken={token} />

        <Pressable style={[styles.continueButton, !localAddress.trim() && styles.disabledButton]} onPress={handleContinue} disabled={!localAddress.trim()} testID="send-address-next-button">
          <ThemedText style={styles.continueButtonText}>Next</ThemedText>
        </Pressable>
      </View>
    </RadialGradientScreen>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 16,
    justifyContent: 'space-between',
  },
  inputSection: {
    marginBottom: 30,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: overlayBackgroundDeeper,
    borderRadius: 20,
    height: 64,
    paddingLeft: 24,
    paddingRight: 12,
    gap: 12,
  },
  inputWrapper: {
    flex: 1,
    justifyContent: 'center',
  },
  inputLabel: {
    color: 'rgba(255, 255, 255, 0.5)',
    fontSize: 14,
    fontWeight: '400',
    marginBottom: 4,
  },
  input: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 16,
    padding: 0,
    margin: 0,
  },
  scanButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    gap: 6,
  },
  errorText: {
    color: 'white',
    fontSize: 14,
    // A message of more than one line wraps inside the row, next to the icon.
    flex: 1,
  },
  continueButton: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    paddingVertical: 16,
    borderRadius: 16,
    marginTop: 'auto',
    marginBottom: 24,
  },
  continueButtonText: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: 16,
    fontWeight: '600',
  },
  disabledButton: {
    opacity: 0.5,
  },
});

export default SendAddress;
