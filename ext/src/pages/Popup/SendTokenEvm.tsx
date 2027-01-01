import assert from 'assert';
import BigNumber from 'bignumber.js';
import { SendIcon } from 'lucide-react';
import React, { useContext, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { SendActions, SendAmount, SendError, SendFee, SendField, SendLead, SendProgress, SendScreen } from '../../components/send/SendParts';
import { EvmWallet } from '@shared/class/evm-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useTokenBalance } from '@shared/hooks/useTokenBalance';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { getTokenList } from '@shared/models/token-list';
import { formatBalance } from '@shared/modules/string-utils';
import { Networks } from '@shared/types/networks';
import { StringNumber } from '@shared/types/string-number';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, SelectFeeSlider, WideButton } from './DesignSystem';
import { TransactionSuccessProps } from './TransactionSuccessEvm';

export interface SendTokenEvmProps {
  contractAddress: string;
}

const SendTokenEvm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { contractAddress } = location.state as SendTokenEvmProps;
  const list = getTokenList(network);
  const token = list.find((token) => token.id === contractAddress);
  const { balance } = useTokenBalance(network, accountNumber, contractAddress, BackgroundCaller);

  const [address, setAddress] = useState<string>(''); // our address
  const [toAddress, setToAddress] = useState<string>('');
  const [bytes, setBytes] = useState<string>(''); // txhex ready to broadcast
  const [amountToSend, setAmountToSend] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [isPreparing, setIsPreparing] = useState<boolean>(false);
  const [fees, setFees] = useState<StringNumber>(); // min fees user will have to pay for the transaction
  const [maxFees, setMaxFees] = useState<StringNumber>(); // max fees user will have to pay for the transaction
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [overpayMultiplier, setOverpayMultiplier] = useState<number>(1);

  const formatBalanceNativeCoin = (balance: StringNumber, network: Networks): string => {
    const decimals = getDecimalsByNetwork(network);
    return new BigNumber(balance)
      .dividedBy(new BigNumber(10).pow(decimals))
      .toFixed(7)
      .replace(/\.?0+$/, '');
  };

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

      const satValueBN = new BigNumber(amountToSend);
      const satValue = satValueBN.multipliedBy(new BigNumber(10).pow(token?.decimals ?? 1)).toString(10);
      navigate('/transaction-success', {
        state: { transactionId, amount: '0', network: network, bytes, recipient: toAddress, amountToken: satValue, tokenContractAddress: token?.id } as TransactionSuccessProps,
      });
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
      assert(token, 'internal error: token not loaded');
      assert(toAddress, 'recipient address empty');
      assert(EvmWallet.isAddressValid(toAddress), 'recipient address is not valid');
      const amt = parseFloat(amountToSend);
      assert(!isNaN(amt), 'Invalid amount');
      assert(amt > 0, 'Amount should be > 0');

      const satValueToSendBN = new BigNumber(amt);
      const satValueToSend = satValueToSendBN.multipliedBy(new BigNumber(10).pow(token.decimals)).toString(10);
      assert(new BigNumber(balance).gte(satValueToSend), 'Not enough balance');

      const e = new EvmWallet();
      const paymentTransaction = await e.createTokenTransferTransaction(address, toAddress, token, satValueToSend);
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

  return (
    <SendScreen
      title={`Send ${token?.name ?? ''}`}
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
      <SendLead note={`on ${getTickerByNetwork(network)}`} />

      <SendField label="Recipient" data-testid="recipient-address-input" type="text" placeholder="Enter the recipient's address" onChange={(event) => setToAddress(event.target.value)} />

      <SendAmount
        label="Amount"
        type="numbers"
        data-testid="amount-input"
        placeholder="0.00"
        onChange={(event) => setAmountToSend(event.target.value)}
        ticker={token?.symbol}
        hint={
          <>
            Available balance: {token?.symbol} {balance ? formatBalance(balance, token?.decimals ?? 1, 2) : ''}
          </>
        }
      />

      {fees && maxFees ? (
        <SendFee
          value={
            <>
              Fees between {formatBalanceNativeCoin(fees, network)} {getTickerByNetwork(network)} and {formatBalanceNativeCoin(maxFees, network)} {getTickerByNetwork(network)}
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

export default SendTokenEvm;
