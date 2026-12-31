import assert from 'assert';
import BigNumber from 'bignumber.js';
import { SendIcon } from 'lucide-react';
import React, { useContext, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useTokenBalance } from '@shared/hooks/useTokenBalance';
import { capitalizeFirstLetter, formatBalance } from '@shared/modules/string-utils';
import { SendActions, SendAmount, SendError, SendField, SendLead, SendProgress, SendResult, SendScreen } from '../../components/send/SendParts';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, WideButton } from './DesignSystem';
import { useBalance } from '@shared/hooks/useBalance';
import { CachedTokenInfo } from '@shared/types/token-info';
import { useScanQR } from '../../hooks/ScanQrContext';
import { walletCanHaveTokens } from '@shared/class/wallets/interface-can-have-tokens';
import { TSupportedLazyInitWalletNetworks } from '@shared/modules/wallet-utils';

import './Send.css';

export interface SendTokenStacksProps {
  tokenPublicKey: string;
}

// Enum for the different steps in the send token flow
export enum SendTokenStacksStep {
  Init,
  Loading,
  Preparing,
  Prepared,
  Sending,
  Sent,
}

const SendTokenStacks: React.FC = () => {
  const [step, setStep] = useState<SendTokenStacksStep>(SendTokenStacksStep.Init);
  const location = useLocation();
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const scanQr = useScanQR();
  const { tokenPublicKey } = location.state as SendTokenStacksProps;
  const allowMemo = tokenPublicKey === 'STX';
  const { balance: balanceNative } = useBalance(network, accountNumber, BackgroundCaller);
  const { balance } = useTokenBalance(network, accountNumber, tokenPublicKey, BackgroundCaller);

  const [toAddress, setToAddress] = useState<string>('');
  const [memo, setMemo] = useState<string>('');
  const [amountToSend, setAmountToSend] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [token, setToken] = useState<CachedTokenInfo>();

  const { askMnemonic } = useContext(AskMnemonicContext);

  // loading token
  useEffect(() => {
    const loadToken = async () => {
      try {
        const wallet = await BackgroundCaller.lazyInitWallet(network as TSupportedLazyInitWalletNetworks, accountNumber);
        assert(walletCanHaveTokens(wallet), 'Not a wallet that can have tokens');

        const tokenBalances = wallet.getTokenBalances();

        for (const token of tokenBalances) {
          if (token.id === tokenPublicKey) {
            setToken(token);
            // setTokenIdentifier(key);
            return;
          }
        }
        setError('Token not found');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error');
      }
    };

    loadToken();
  }, [accountNumber, network, tokenPublicKey]);

  useEffect(() => {
    // do nothing, just to trigger a re-render when balanceNative changes
  }, [balanceNative, network]);

  const actuallySend = async () => {
    try {
      assert(token, 'internal error: token not loaded');
      setStep(SendTokenStacksStep.Sending);
      await new Promise((resolve) => setTimeout(resolve, 200)); // propagate ui
      const wallet = await BackgroundCaller.lazyInitWallet(network as TSupportedLazyInitWalletNetworks, accountNumber);
      assert(walletCanHaveTokens(wallet), 'Not a wallet that can have tokens');

      const satValueToSend = new BigNumber(amountToSend).multipliedBy(new BigNumber(10).pow(token.decimals)).toFixed(0);

      const transactionId = await wallet.transferToken(token.id, BigInt(satValueToSend), toAddress, memo);

      if (transactionId) {
        setStep(SendTokenStacksStep.Sent);
      } else {
        setError('Error: transaction failed (unknown error)');
      }
    } catch (error: any) {
      setError(error.message);
      setStep(SendTokenStacksStep.Init);
    }
  };

  const prepareTransaction = async () => {
    setStep(SendTokenStacksStep.Loading);
    await new Promise((resolve) => setTimeout(resolve, 200)); // propagate ui
    setError('');
    try {
      assert(balance, 'internal error: balance not loaded');
      assert(token, 'internal error: token not loaded');
      assert(toAddress, 'recipient address empty');
      const amt = parseFloat(amountToSend);
      assert(!isNaN(amt), 'Invalid amount');
      assert(amt > 0, 'Amount should be > 0');

      const satValueToSendBN = new BigNumber(amt);
      const satValueToSend = satValueToSendBN.multipliedBy(new BigNumber(10).pow(token.decimals)).toString(10);
      assert(new BigNumber(balance).gte(satValueToSend), 'Not enough balance');

      await askMnemonic(); // asking only to make sure user knows it, we dont actually need it
      setStep(SendTokenStacksStep.Prepared);
    } catch (error: any) {
      console.error(error.message);
      setError(error.message);
    }
  };

  return (
    <SendScreen
      title={`Send ${token?.name ?? ''}`}
      showBackButton={step !== SendTokenStacksStep.Sending && step !== SendTokenStacksStep.Sent}
      footer={
        <>
          {error ? <SendError>{error}</SendError> : null}

          {step === SendTokenStacksStep.Loading ? <SendProgress>loading...</SendProgress> : null}
          {step === SendTokenStacksStep.Sending ? <SendProgress>sending...</SendProgress> : null}

          {step === SendTokenStacksStep.Init ? (
            <WideButton data-testid="send-screen-send-button" onClick={prepareTransaction}>
              <SendIcon />
              Send
            </WideButton>
          ) : null}

          {step === SendTokenStacksStep.Prepared ? (
            <SendActions>
              <HodlButton onHold={actuallySend}>
                <SendIcon />
                Hold to confirm send
              </HodlButton>
              <Button
                className="lz-btn--ghost"
                onClick={() => {
                  setStep(SendTokenStacksStep.Init);
                  setError('');
                }}
              >
                Cancel
              </Button>
            </SendActions>
          ) : null}

          {step === SendTokenStacksStep.Sent ? (
            <WideButton
              onClick={() => {
                setStep(SendTokenStacksStep.Init);
                setError('');
              }}
            >
              Send Another
            </WideButton>
          ) : null}
        </>
      }
    >
      <SendLead note={`on ${capitalizeFirstLetter(network)}`} />

      {step !== SendTokenStacksStep.Sent ? (
        <>
          <SendField
            label="Recipient"
            data-testid="recipient-address-input"
            type="text"
            placeholder="Enter the recipient's address"
            onChange={(event) => setToAddress(event.target.value)}
            value={toAddress}
            onScan={async () => {
              const scanned = await scanQr();
              console.log({ scanned });
              if (scanned) {
                setToAddress(scanned);
              }
            }}
          />

          <SendAmount
            label="Amount"
            type="numbers"
            data-testid="amount-input"
            placeholder="0.00"
            onChange={(event) => setAmountToSend(event.target.value)}
            ticker={token?.symbol}
            hint={
              <>
                Available balance: {token?.symbol} {balance ? formatBalance(balance, token?.decimals ?? 2, token?.decimals ?? 2) : ''}
              </>
            }
          />

          {allowMemo ? <SendField data-testid="memo-input" placeholder="memo" onChange={(event) => setMemo(event.target.value)} /> : null}
        </>
      ) : null}

      {step === SendTokenStacksStep.Sent ? (
        <SendResult tone="success" title="Transaction Sent!">
          <p className="lz-text">Your token transfer was successful.</p>
        </SendResult>
      ) : null}
    </SendScreen>
  );
};

export default SendTokenStacks;
