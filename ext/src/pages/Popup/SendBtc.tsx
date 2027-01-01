import assert from 'assert';
import BigNumber from 'bignumber.js';
import * as bip21 from 'bip21';
import { SendIcon } from 'lucide-react';
import { default as React, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate, useLocation } from 'react-router';

import * as BlueElectrum from '@shared/blue_modules/BlueElectrum';
import { TFeeEstimate } from '@shared/blue_modules/BlueElectrum';
import { HDSegwitBech32Wallet } from '@shared/class/wallets/hd-segwit-bech32-wallet';
import { CreateTransactionTarget } from '@shared/class/wallets/types';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { NETWORK_SPARK, Networks } from '@shared/types/networks';
import { useBalance } from '@shared/hooks/useBalance';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { formatBalance } from '@shared/modules/string-utils';
import { withRetry } from '@shared/modules/tenacity';
import { SendActions, SendAmount, SendError, SendFee, SendField, SendProgress, SendResult, SendScreen } from '../../components/send/SendParts';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, Input, Modal, RadioButton, WideButton } from './DesignSystem';
import ClipboardBackdoor from './components/ClipboardBackdoor';
import { GetBtcSendDataResponse } from '@shared/types/IBackgroundCaller';

import './Send.css';

type TFeeRateOptions = { [rate: number]: number };

export interface SendBtcParams {
  toAddress?: string;
  amount?: string;
  xArkSwapTo?: Networks;
}

const SendBtc: React.FC = () => {
  const scanQr = useScanQR();
  const navigate = useNavigate();
  const location = useLocation();
  const [toAddress, setToAddress] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [xArkSwapTo, setXArkSwapTo] = useState<Networks | undefined>(undefined);
  const xArkSwap = Boolean(xArkSwapTo);
  const [error, setError] = useState<string>('');
  const [sendState, setSendState] = useState<'idle' | 'preparing' | 'prepared' | 'success'>('idle');
  const [customFeeRate, setCustomFeeRate] = useState<number | undefined>(); // fee rate that user selected
  const [estimateFees, setEstimateFees] = useState<undefined | TFeeEstimate>(); // estimated fees that we are loading from electrum
  const [sendData, setSendData] = useState<undefined | GetBtcSendDataResponse>(undefined);
  const [txhex, setTxhex] = useState<string>('');
  const [actualFee, setActualFee] = useState<number>();
  const { network, setNetwork } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);
  const { balance } = useBalance(network, accountNumber, BackgroundCaller);
  const [showFeeModal, setShowFeeModal] = useState(false);

  // Handle parameters from location state (e.g., from swap flow)
  useEffect(() => {
    const state = location.state as SendBtcParams;
    if (!state) return;
    if (state.toAddress) {
      setToAddress(state.toAddress);
    }
    if (state.amount) {
      setAmount(state.amount);
    }
    if (state.xArkSwapTo) {
      setXArkSwapTo(state.xArkSwapTo);
    }
  }, [location.state]);

  const feeRate = useMemo(() => {
    if (customFeeRate !== undefined) return customFeeRate;
    if (estimateFees) return estimateFees.medium;
    return 1;
  }, [customFeeRate, estimateFees]);

  // for each value from estimateFees we calculate the actual fee for the transaction
  const feeRateOptions: TFeeRateOptions = useMemo(() => {
    if (!sendData?.utxos) {
      return {};
    }
    const options = new Set<number>([feeRate]);
    if (estimateFees) {
      options.add(estimateFees.slow);
      options.add(estimateFees.medium);
      options.add(estimateFees.fast);
    }

    // construct targets, if something goes wrong, we will try to construct a transaction with minimum amount
    const satValueBN = new BigNumber(parseFloat(amount));
    const satValue = satValueBN.multipliedBy(new BigNumber(10).pow(getDecimalsByNetwork(network))).toNumber();
    const targets: CreateTransactionTarget[] = [
      {
        address: new HDSegwitBech32Wallet().isAddressValid(toAddress) ? toAddress : '36JxaUrpDzkEerkTf1FzwHNE1Hb7cCjgJV',
        value: Number.isNaN(satValue) ? 546 : satValue,
      },
    ];

    // for each fee rate, we try to construct a transaction and calculate the fee
    const result: { [key: number]: number } = {};
    Array.from(options).forEach((v) => {
      try {
        const tempWallet = new HDSegwitBech32Wallet();
        const { fee } = tempWallet.coinselect(sendData.utxos, targets, v);
        result[v] = fee;
      } catch (e: any) {
        if (e.message.includes('Not enough')) {
          // if we don't have enough funds, construct maximum possible transaction
          const targets2 = targets.map((t, index) => (index > 0 ? { ...t, value: 546 } : { address: t.address }));
          try {
            const tempWallet = new HDSegwitBech32Wallet();
            const { fee } = tempWallet.coinselect(sendData.utxos, targets2, v);
            result[v] = fee;
          } catch (e) {}
        }
      }
    });

    return result;
  }, [feeRate, estimateFees, sendData?.utxos, amount, toAddress, network]);

  useEffect(() => {
    (async () => {
      try {
        await withRetry(async () => {
          console.log('fetching estimateFees...');
          if (!BlueElectrum.mainConnected) {
            await BlueElectrum.connectMain();
          }
          const r = await BlueElectrum.estimateFees();
          console.log('...done fetching estimateFees!');
          setEstimateFees(r);
        });
      } catch (e: any) {
        console.log('Failed to fetch fees after retries', e);
        setError('Failed to load fee estimates');
      }
    })();
  }, []);

  // The side panel can stay on this screen for hours: the fees and the coins are kept fresh until the transaction is made.
  useEffect(() => {
    if (sendState !== 'idle') return;
    const refreshFees = async () => {
      if (!BlueElectrum.mainConnected) await BlueElectrum.connectMain();
      setEstimateFees(await BlueElectrum.estimateFees());
    };
    const refreshSendData = async () => setSendData(await BackgroundCaller.getBtcSendData(accountNumber));
    const timer = setInterval(() => {
      refreshFees().catch((e) => console.log('Failed to refresh fees', e));
      refreshSendData().catch((e) => console.log('Failed to refresh UTXOs', e));
    }, 60_000);
    return () => clearInterval(timer);
  }, [sendState, accountNumber]);

  useEffect(() => {
    (async () => {
      try {
        await withRetry(async () => {
          console.log('fetching getBtcSendData...');
          const r = await BackgroundCaller.getBtcSendData(accountNumber);
          console.log('...done fetching getBtcSendData!');
          setSendData(r);
        });
      } catch (e: any) {
        console.log('Failed to fetch UTXOs after retries', e);
        setError('Failed to load UTXOs');
      }
    })();
  }, [accountNumber]);

  const actualSend = async () => {
    try {
      if (!BlueElectrum.mainConnected) {
        await BlueElectrum.connectMain();
      }
      const result = await BlueElectrum.broadcastV2(txhex);
      if (!result) {
        throw new Error('Transaction failed');
      }
      setSendState('success');
    } catch (error: any) {
      setError(error.message);
    }
  };

  const prepareTransaction = async () => {
    const w = new HDSegwitBech32Wallet();
    setSendState('preparing');
    setError('');
    try {
      // check amount
      assert(balance, 'internal error: balance not loaded');
      const amt = parseFloat(amount);
      assert(!isNaN(amt), 'Invalid amount');
      assert(amt > 0, 'Amount should be > 0');
      const satValueBN = new BigNumber(amt);
      const satValue = satValueBN.multipliedBy(new BigNumber(10).pow(getDecimalsByNetwork(network))).toString(10);
      assert(new BigNumber(balance).gte(satValue), 'Not enough balance');

      // check address
      assert(toAddress, 'recipient address empty');
      if (!w.isAddressValid(toAddress)) {
        throw new Error('recipient address is not valid');
      }

      // check that we have utxos and change address
      assert(sendData?.utxos, 'internal error: utxo not loaded');
      assert(sendData?.changeAddress, 'internal error: change address not loaded');

      // ask for password to verify user can unlock the wallet
      const mnemonic = await askMnemonic();
      w.setSecret(mnemonic);
      w.setDerivationPath(`m/84'/0'/${accountNumber}'`);

      // construct transaction
      const targets: CreateTransactionTarget[] = [
        {
          address: toAddress,
          value: Number(satValue),
        },
      ];

      // setting up internals of a wallet to properly function:
      for (const [key, value] of Object.entries(sendData.extraProperties)) {
        (w as any)[key] = value;
      }

      const { tx, fee } = w.createTransaction(sendData.utxos, targets, feeRate, sendData.changeAddress);
      assert(tx, 'Internal error: Wallet.createTransaction failed');
      setTxhex(tx.toHex());
      setActualFee(fee);
      setSendState('prepared');
    } catch (error: any) {
      console.error(error.message);
      setError(error.message);
      setSendState('idle');
    }
  };

  const handleChangeCustom = (e: React.ChangeEvent<HTMLInputElement>) => {
    setCustomFeeRate(Number(e.target.value));
  };

  const handleBack = () => {
    if (xArkSwap && xArkSwapTo) {
      setNetwork(xArkSwapTo);
    }
    navigate('/');
  };

  const ticker = getTickerByNetwork(network);

  if (sendState === 'success') {
    return (
      <SendScreen title={`Send ${ticker}`} showBackButton={false} footer={<WideButton onClick={handleBack}>Back to Wallet</WideButton>}>
        <SendResult tone="success" title="Sent!">
          <p className="lz-text">
            {xArkSwap && xArkSwapTo
              ? xArkSwapTo === NETWORK_SPARK
                ? 'Spark swap initiated! Wait for 3 confirmations, then you will be able to claim the funds on the Spark network.'
                : 'Arkade swap initiated! Wait for 1 confirmation, then you will be able to claim the funds inside Arkade.'
              : `Your ${ticker} are on their way`}
          </p>
        </SendResult>
      </SendScreen>
    );
  }

  return (
    <SendScreen
      title={`Send ${ticker}`}
      onBackPress={xArkSwap ? handleBack : undefined}
      footer={
        <>
          {error ? <SendError>{error}</SendError> : null}

          {sendState === 'preparing' ? <SendProgress>loading...</SendProgress> : null}

          {sendState === 'idle' ? (
            <WideButton data-testid="send-screen-send-button" onClick={prepareTransaction} disabled={!sendData}>
              <SendIcon />
              Send
            </WideButton>
          ) : null}

          {sendState === 'prepared' ? (
            <SendActions>
              <HodlButton onHold={actualSend}>
                <SendIcon />
                Hold to confirm send
              </HodlButton>
              <Button
                className="lz-btn--ghost"
                onClick={() => {
                  setSendState('idle');
                  setTxhex('');
                }}
              >
                Cancel
              </Button>
            </SendActions>
          ) : null}
        </>
      }
    >
      <SendField
        label="Recipient"
        data-testid="recipient-address-input"
        type="text"
        placeholder="Enter the recipient's address"
        onChange={(event) => setToAddress(event.target.value)}
        value={toAddress}
        disabled={xArkSwap}
        onScan={async () => {
          const scanned = await scanQr();
          console.log({ scanned });
          if (scanned) {
            try {
              const decoded = bip21.decode(scanned);
              if (decoded?.address) setToAddress(decoded.address);
              if (decoded?.options?.amount) setAmount(String(decoded.options.amount));
            } catch (_) {
              setToAddress(scanned);
            }
          }
        }}
      />

      <SendAmount
        label="Amount"
        type="number"
        data-testid="amount-input"
        placeholder="0.00"
        onChange={(event) => setAmount(event.target.value)}
        value={amount}
        ticker={ticker}
        hint={
          <>
            Available balance: {balance ? formatBalance(balance, getDecimalsByNetwork(network), 8) : ''} {ticker}
          </>
        }
      />

      {sendState === 'idle' ? (
        <SendFee
          label="Network Fee"
          value={
            <>
              {feeRate} sats/vbyte{feeRateOptions[feeRate] && <> ({feeRateOptions[feeRate]} sats)</>}
            </>
          }
          action={
            <Button data-testid="change-fee-button" onClick={() => setShowFeeModal(true)}>
              Change Fee
            </Button>
          }
        />
      ) : null}

      {sendState === 'prepared' ? (
        <>
          <SendFee label="Actual fee for this transaction" value={`${formatBalance(String(actualFee), getDecimalsByNetwork(network), 8)} ${ticker}`} />
          <ClipboardBackdoor text={txhex} />
        </>
      ) : null}

      {showFeeModal && (
        <Modal onClose={() => setShowFeeModal(false)}>
          <h3 className="lz-sheet-title">Select Network Fee</h3>

          {estimateFees && (
            <div className="send-fee-options">
              <RadioButton
                data-testid="fee-economy-radio"
                label={`Economy (${estimateFees.slow} sat/vbyte)` + (feeRateOptions[estimateFees.slow] ? ` ≈ ${feeRateOptions[estimateFees.slow]} sats` : '')}
                name="feeOption"
                checked={feeRate === estimateFees.slow}
                onChange={() => setCustomFeeRate(estimateFees.slow)}
              />

              <RadioButton
                data-testid="fee-standard-radio"
                label={`Standard (${estimateFees.medium} sat/vbyte)` + (feeRateOptions[estimateFees.medium] ? ` ≈ ${feeRateOptions[estimateFees.medium]} sats` : '')}
                name="feeOption"
                checked={feeRate === estimateFees.medium}
                onChange={() => setCustomFeeRate(estimateFees.medium)}
              />

              <RadioButton
                data-testid="fee-priority-radio"
                label={`Priority (${estimateFees.fast} sat/vbyte)` + (feeRateOptions[estimateFees.fast] ? ` ≈ ${feeRateOptions[estimateFees.fast]} sats` : '')}
                name="feeOption"
                checked={feeRate === estimateFees.fast}
                onChange={() => setCustomFeeRate(estimateFees.fast)}
              />
            </div>
          )}

          <label className="send-fee-custom">
            <span className="lz-label">Custom (sat/vbyte)</span>
            <Input data-testid="custom-fee-input" type="number" value={feeRate} min={1} onChange={handleChangeCustom} />
          </label>

          <WideButton data-testid="fee-done-button" disabled={!customFeeRate} onClick={() => setShowFeeModal(false)}>
            Done
          </WideButton>
        </Modal>
      )}
    </SendScreen>
  );
};

export default SendBtc;
