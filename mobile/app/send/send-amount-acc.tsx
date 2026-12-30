import { Ionicons } from '@expo/vector-icons';
import BigNumber from 'bignumber.js';
import { Stack, useRouter } from 'expo-router';
import React, { useContext, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from 'react-native';
import useSWR from 'swr';
import Pressable from '../../components/Pressable';

import AmountInput from '@/components/AmountInput';
import RadialGradientScreen from '@/components/RadialGradientScreen';
import ScreenSendHeader from '@/components/navigation/ScreenSendHeader';
import { ThemedText } from '@/components/ThemedText';
import { overlayBackgroundDeeper } from '@shared/constants/Colors';
import { SendAssetProps, withAsset } from '@/hooks/withAsset';
import { BackgroundExecutor } from '@/src/modules/background-executor';
import { RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { useRgbFeeRate } from '@shared/hooks/useRgbFeeRate';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { formatBalance } from '@shared/modules/string-utils';
import { isRgbNetwork } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';
import { validateAddress } from '@shared/modules/wallet-utils';
import { useSendFlow } from './_layout';

const SendAmountAcc: React.FC<SendAssetProps> = ({ balance, exchangeRate, ticker, token, decimals }) => {
  const router = useRouter();
  const { network, address: recipientAddress, amount: contextAmount, setAmount: setContextAmount, denomination, setDenomination, memo: contextMemo, setMemo: setContextMemo } = useSendFlow();

  const [localAmount, setLocalAmount] = useState(contextAmount);
  const [localMemo, setLocalMemo] = useState(contextMemo);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const formattedBalance = formatBalance(balance || '0', decimals);

  // Bitcoin from the RGB wallet pays its fee out of the same balance, so the most that can be sent is less than the
  // balance. When it cannot be read, the checks below go by the balance and the engine has the last word.
  const { accountNumber } = useContext(AccountNumberContext);
  const paysFeeFromBalance = isRgbNetwork(network) && !token;
  // The balance is in the key: when it changes, the outputs did.
  // At medium once the estimates are in: the confirm screen can pick another rate.
  const { feeRate } = useRgbFeeRate(network, accountNumber, BackgroundExecutor);
  const { data: maxSendable = null, mutate: loadMaxSendable } = useSWR(paysFeeFromBalance ? ['rgbMaxBtcSend', network, accountNumber, balance, feeRate] : null, async () => {
    if (!isRgbNetwork(network)) return null;
    const wallet = await BackgroundExecutor.lazyInitWallet(network, accountNumber);
    return wallet instanceof RgbWallet ? wallet.maxBtcSendSats(feeRate) : null;
  });

  const handleDenominationSwitch = () => {
    if (exchangeRate) {
      setDenomination(denomination === 'Native' ? 'Fiat' : 'Native');
    }
  };

  const handleAmountChange = (text: string) => {
    const normalized = text.replace(',', '.');
    if (normalized === '' || /^\d*\.?\d*$/.test(normalized)) {
      setLocalAmount(normalized);
      setErrorMessage(null);
    }
  };

  const handleMaxPress = async () => {
    if (!balance) return;
    const max = paysFeeFromBalance ? (maxSendable ?? (await loadMaxSendable().catch(() => null)) ?? null) : null;
    setLocalAmount(max === null ? formattedBalance : formatBalance(String(max), decimals));
    setErrorMessage(null);
  };

  const validate = () => {
    if (!recipientAddress?.trim()) return 'Recipient address is required';

    try {
      const isValid = validateAddress(network, recipientAddress);
      if (!isValid) return 'Invalid recipient address';
    } catch (error: any) {
      return error.message || 'Invalid recipient address';
    }

    if (!localAmount) return 'Please enter an amount';
    if (localAmount.includes('.') && localAmount.split('.')[1]?.length > decimals) {
      return `Maximum ${decimals} decimal place${decimals !== 1 ? 's' : ''} allowed`;
    }

    const amt = parseFloat(localAmount);
    if (isNaN(amt) || amt <= 0) return 'Amount must be greater than 0';
    if (!balance) return 'Balance not loaded';

    const amountInBase = new BigNumber(amt).multipliedBy(new BigNumber(10).pow(decimals));
    if (amountInBase.isNaN() || amountInBase.lte(0)) return 'Invalid amount';
    if (new BigNumber(balance).lt(amountInBase)) {
      // RGB: what just arrived, or the change of the last send, is not spendable until its confirmation. Say so instead of a bare "no funds".
      const pending = (token as CachedTokenInfo | undefined)?.pendingBalance;
      if (pending && new BigNumber(balance).plus(pending).gte(amountInBase)) return `${formatBalance(pending, decimals)} ${ticker} are waiting for a confirmation, about 10 minutes`;
      return 'Insufficient balance';
    }
    if (maxSendable !== null && amountInBase.gt(maxSendable)) return `At most ${formatBalance(String(maxSendable), decimals)} ${ticker} can be sent: the rest pays the network fee`;
    return null;
  };

  const handleNext = async () => {
    // For account-based wallets, we don't create a transaction hex
    // Instead, we store the amount and let send-confirm handle the actual payment
    const err = validate();
    if (err) {
      setErrorMessage(err);
      return;
    }
    setErrorMessage(null);
    setContextAmount(localAmount);
    setContextMemo(localMemo || '');
    router.push('/send/send-confirm');
  };

  const buttonDisabled = !localAmount || !!errorMessage;

  return (
    <RadialGradientScreen network={network} scroll={true}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenSendHeader network={network} title={`Send ${ticker}`} />

      <KeyboardAvoidingView style={styles.keyboardAvoidingView} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 20}>
        <View style={styles.container}>
          <View style={styles.inputSection}>
            <AmountInput
              value={localAmount}
              onChangeText={handleAmountChange}
              ticker={ticker}
              balance={formattedBalance}
              exchangeRate={exchangeRate !== undefined ? String(exchangeRate) : undefined}
              denomination={denomination}
              decimals={decimals}
              onDenominationSwitch={handleDenominationSwitch}
              onMaxPress={handleMaxPress}
              onBalancePress={handleMaxPress}
              testID="send-amount-acc-input"
            />

            {errorMessage && (
              <View style={styles.errorContainer}>
                <Ionicons name="close" size={16} color="white" />
                <ThemedText style={styles.errorText}>{errorMessage}</ThemedText>
              </View>
            )}

            {/* Memo field - only shown for Stacks STX token */}
            {token?.id === 'STX' && (
              <View style={styles.memoSection}>
                <ThemedText style={styles.memoLabel}>Memo (optional)</ThemedText>
                <TextInput
                  style={styles.memoInput}
                  value={localMemo}
                  onChangeText={setLocalMemo}
                  placeholder="Enter memo"
                  placeholderTextColor="rgba(255, 255, 255, 0.6)"
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline={false}
                />
              </View>
            )}
          </View>

          <Pressable style={[styles.continueButton, buttonDisabled && styles.disabledButton]} onPress={handleNext} disabled={buttonDisabled} testID="send-amount-acc-next-button">
            <ThemedText style={styles.continueButtonText}>Next</ThemedText>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </RadialGradientScreen>
  );
};

export default withAsset(SendAmountAcc);

const styles = StyleSheet.create({
  keyboardAvoidingView: {
    flex: 1,
  },
  container: {
    flex: 1,
    paddingHorizontal: 16,
    justifyContent: 'space-between',
  },
  inputSection: {
    marginBottom: 16,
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
  },
  continueButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    paddingVertical: 16,
    borderRadius: 16,
    gap: 8,
    marginTop: 'auto',
  },
  continueButtonText: {
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: 16,
    fontWeight: '600',
  },
  disabledButton: {
    opacity: 0.5,
  },
  memoSection: {
    marginTop: 24,
  },
  memoLabel: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 14,
    fontWeight: '500',
    marginBottom: 8,
  },
  memoInput: {
    backgroundColor: overlayBackgroundDeeper,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: 'rgba(255, 255, 255, 0.9)',
    fontSize: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
});
