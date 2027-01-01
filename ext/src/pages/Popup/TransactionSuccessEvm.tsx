import React, { useEffect, useState } from 'react';
import { WideButton } from './DesignSystem';
import { Copy } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import { Networks } from '@shared/types/networks';
import { getDecimalsByNetwork, getExplorerUrlByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { SendAlert, SendResult, SendRow, SendScreen, SendSection } from '../../components/send/SendParts';
import BigNumber from 'bignumber.js';
import { useTransactionReceipt } from '@shared/hooks/useTransactionReceipt';
import { ethers } from 'ethers';
import { capitalizeFirstLetter, formatBalance, hexToDec } from '@shared/modules/string-utils';
import { getTokenList } from '@shared/models/token-list';

import './Send.css';

export interface TransactionSuccessProps {
  amount: string; // in sats
  amountToken?: string; // if we sent token then this field is present
  tokenContractAddress?: string; // if we sent token then this field is present
  recipient: string;
  network: Networks;
  transactionId: string;
  bytes: string; // txhex
}

const TransactionSuccessEvm: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { transactionId, amount, recipient, network, bytes, amountToken, tokenContractAddress } = location.state as TransactionSuccessProps;
  const { receipt } = useTransactionReceipt(network, transactionId);

  const list = getTokenList(network);
  const tokenInfo = list.find((token) => token.id === tokenContractAddress);

  const [showTimedOutTxIcon, setShowTimedOutTxIcon] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setShowTimedOutTxIcon(!receipt);
    }, 45_000);

    return () => clearTimeout(timer);
  }, [receipt]);

  function calculateFees() {
    if (!receipt) return 0;

    if (!receipt.gasUsed && !receipt.effectiveGasPrice) return '?';
    if (receipt.gasUsed && !receipt.effectiveGasPrice) {
      // probably tx type 0, where we know the gas used and the gasprice is hardcoded in tx itself
      const p = ethers.Transaction.from(bytes);
      if (p.gasPrice) {
        const i = new BigNumber(p.gasPrice.toString()).multipliedBy(new BigNumber(receipt.gasUsed.toString())).toString();
        // not using ethers bignumber cause its faulty, BigNumber.js is better
        return new BigNumber(i).dividedBy(Math.pow(10, getDecimalsByNetwork(network))).toString() + ' ' + getTickerByNetwork(network);
      }
      return '???';
    }

    const fee = new BigNumber(receipt.gasUsed as unknown as string)
      .multipliedBy(receipt.effectiveGasPrice as unknown as string)
      .dividedBy(Math.pow(10, getDecimalsByNetwork(network)))
      .toString();
    return fee + ' ' + getTickerByNetwork(network);
  }

  return (
    <SendScreen
      title={`Send ${tokenInfo?.name ?? getTickerByNetwork(network)}`}
      network={network}
      onBackPress={() => navigate('/')}
      footer={<WideButton onClick={async () => window.open(getExplorerUrlByNetwork(network) + '/tx/' + transactionId, '_blank')}>View in Explorer</WideButton>}
    >
      {receipt && hexToDec(receipt.status) === 1 ? <SendResult compact tone="success" title="Transaction sent successfully!" /> : null}

      {receipt && hexToDec(receipt.status) === 0 ? <SendResult compact tone="error" title="Transaction failed" /> : null}

      {!receipt ? <SendResult compact tone="pending" title="Waiting for a transaction..." /> : null}

      {showTimedOutTxIcon && !receipt && <SendAlert>Transaction can not be found on the blockchain. Insufficient fee?</SendAlert>}

      <SendSection title="Summary of your recent transaction">
        {+amount ? (
          <SendRow label="Amount">
            {formatBalance(amount, getDecimalsByNetwork(network))} {getTickerByNetwork(network)}
          </SendRow>
        ) : null}

        {amountToken && tokenInfo ? (
          <SendRow label="Amount">
            {formatBalance(amountToken, tokenInfo.decimals, 2)} {tokenInfo.symbol}
          </SendRow>
        ) : null}

        {receipt ? <SendRow label="Fee paid">{calculateFees()}</SendRow> : null}

        <SendRow label="Recipient" mono text>
          {recipient}
        </SendRow>

        <SendRow label="Network">{capitalizeFirstLetter(network)}</SendRow>

        <SendRow
          label="Transaction ID"
          mono
          clip
          action={
            <button type="button" className="send-copy" aria-label="Copy transaction ID" onClick={() => navigator.clipboard.writeText(transactionId)}>
              <Copy size={16} />
            </button>
          }
        >
          {transactionId.replace('0x', '')}
        </SendRow>
      </SendSection>
    </SendScreen>
  );
};

export default TransactionSuccessEvm;
