import assert from 'assert';
import BigNumber from 'bignumber.js';
import { SendIcon } from 'lucide-react';
import React, { useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { EvmWallet } from '@shared/class/evm-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useBalance } from '@shared/hooks/useBalance';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { formatBalance } from '@shared/modules/string-utils';
import { StringNumber } from '@shared/types/string-number';
import { SendActions, SendAmount, SendError, SendFee, SendField, SendProgress, SendScreen } from '../../components/send/SendParts';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, SelectFeeSlider, WideButton } from './DesignSystem';
import { TransactionSuccessProps } from './TransactionSuccessEvm';

const SendEvm: React.FC = () => {
  const scanQr = useScanQR();
  const navigate = useNavigate();
  const [address, setAddress] = useState<string>(''); // our address
  const [toAddress, setToAddress] = useState<string>('');
  const [bytes, setBytes] = useState<string>(''); // txhex ready to broadcast
  const [amount, setAmount] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [isPreparing, setIsPreparing] = useState<boolean>(false);
  const [fees, setFees] = useState<StringNumber>(); // min fees user will have to pay for the transaction
  const [maxFees, setMaxFees] = useState<StringNumber>(); // max fees user will have to pay for the transaction
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);
  const { balance } = useBalance(network, accountNumber, BackgroundCaller);
  const [overpayMultiplier, setOverpayMultiplier] = useState<number>(1);

  useEffect(() => {
    BackgroundCaller.getAddress(network, accountNumber).then((addressResponse) => {
      setAddress(addressResponse);
    });
  }, [accountNumber, network]);

  const broadcastTransaction = async () => {
    try {
      console.log('broadcasting', bytes);
      const e = new EvmWallet();
      const transactionId = await e.broadcastTransaction(network, bytes);
      console.log('broadcasted:', transactionId);
      if (typeof transactionId !== 'string') {
        throw new Error('Error: ' + JSON.stringify(transactionId));
      }

      const satValueBN = new BigNumber(amount);
      const satValue = satValueBN.multipliedBy(new BigNumber(10).pow(getDecimalsByNetwork(network))).toString(10);
      navigate('/transaction-success', { state: { transactionId, amount: satValue, network: network, bytes, recipient: toAddress } as TransactionSuccessProps });
    } catch (error: any) {
      setError(error.message);
    }
  };

  const prepareTransaction = async () => {
    setIsPreparing(true);
    setError('');
    try {
      assert(address, 'internal error: address not loaded');
      assert(balance, 'internal error: balance not loaded');
      assert(toAddress, 'recipient address empty');
      assert(EvmWallet.isAddressValid(toAddress), 'recipient address is not valid');
      const amt = parseFloat(amount);
      assert(!isNaN(amt), 'Invalid amount');
      assert(amt > 0, 'Amount should be > 0');

      const satValueBN = new BigNumber(amt);
      const satValue = satValueBN.multipliedBy(new BigNumber(10).pow(getDecimalsByNetwork(network))).toString(10);
      assert(new BigNumber(balance).gte(satValue), 'Not enough balance');

      const e = new EvmWallet();
      const paymentTransaction = await e.createPaymentTransaction(address, toAddress, satValue);
      const feeData = await e.getFeeData(network);
      let baseFee;
      try {
        baseFee = await e.getBaseFeePerGas(network);
      } catch (_) {
        baseFee = 0n;
      }
      const prepared = await e.prepareTransaction(paymentTransaction, network, feeData, BigInt(overpayMultiplier));

      // calculating fees
      console.log('feeData=', feeData);

      console.log('lastBaseFeePerGas=', baseFee.toString());
      console.log('feeData.maxFeePerGas=', feeData.maxFeePerGas?.toString());
      console.log('feeData.maxPriorityFeePerGas=', feeData.maxPriorityFeePerGas?.toString());
      console.log('feeData.gasPrice=', feeData.gasPrice?.toString());
      console.log('prepared.gasLimit=', prepared.gasLimit?.toString());

      const calculatedMinFee = e.calculateMinFee(baseFee, prepared);
      const calculatedMaxFee = e.calculateMaxFee(prepared);

      setFees(calculatedMinFee);
      setMaxFees(calculatedMaxFee);

      console.log('calculatedFee=', calculatedMinFee);
      console.log('calculatedMaxFee=', calculatedMaxFee);

      const mnemonic = await askMnemonic();
      const bytes = await e.signTransaction(prepared, mnemonic, accountNumber);
      setBytes(bytes);
    } catch (error: any) {
      console.error(error.message);
      setError(error.message);
    } finally {
      setIsPreparing(false);
    }
  };

  const ticker = getTickerByNetwork(network);

  return (
    <SendScreen
      title={`Send ${ticker}`}
      footer={
        <>
          {error ? <SendError>{error}</SendError> : null}

          {isPreparing ? <SendProgress>loading...</SendProgress> : null}

          {!isPreparing && !bytes ? (
            <WideButton data-testid="send-screen-send-button" onClick={prepareTransaction}>
              <SendIcon />
              Send
            </WideButton>
          ) : null}

          {bytes ? (
            <SendActions>
              <HodlButton onHold={broadcastTransaction}>
                <SendIcon />
                Hold to confirm send
              </HodlButton>
              <Button
                className="lz-btn--ghost"
                onClick={() => {
                  setBytes('');
                  setFees(undefined);
                  setMaxFees(undefined);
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
        onChange={(event) => setAmount(event.target.value)}
        ticker={ticker}
        hint={
          <>
            Available balance: {balance ? formatBalance(balance, getDecimalsByNetwork(network)) : ''} {ticker}
          </>
        }
      />

      {fees && maxFees ? (
        <SendFee
          value={
            <>
              Fees between {formatBalance(fees, getDecimalsByNetwork(network))} {ticker} and {formatBalance(maxFees, getDecimalsByNetwork(network))} {ticker}
            </>
          }
        />
      ) : null}

      {!bytes && !isPreparing ? (
        <SendFee label="Fee priority" value={`${overpayMultiplier}x`}>
          <SelectFeeSlider
            aria-label="Fee priority"
            defaultValue={overpayMultiplier}
            onChange={(v) => {
              setOverpayMultiplier(v);
            }}
          />
        </SendFee>
      ) : null}
    </SendScreen>
  );
};

export default SendEvm;
