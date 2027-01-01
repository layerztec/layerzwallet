import { Globe, SendIcon } from 'lucide-react';
import React, { useContext, useState } from 'react';

import { EvmWallet } from '@shared/class/evm-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { formatBalance, hexToDec } from '@shared/modules/string-utils';
import { StringNumber } from '@shared/types/string-number';
import { AskMnemonicContext } from '../../../hooks/AskMnemonicContext';
import { BackgroundCaller } from '../../../modules/background-caller';
import { Messenger } from '../../../modules/messenger';
import { Screen } from '../../../components/Screen';
import { Button, HodlButton, SelectFeeSlider, WideButton } from '../DesignSystem';

import '../Action.css';

interface SendTransactionArgs {
  params: any[];
  id: number;
  from: string;
}

/**
 * This screen and such are basically single purpose popups that are supposed to get some sort of response from the user
 * and post data back via a message (there's a content script on the other end that will fulfill the promise for a web3 provider)
 */
export function SendTransaction(args: SendTransactionArgs) {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [minFees, setMinFees] = useState<StringNumber>(); // min fees user will have to pay for the transaction
  const [maxFees, setMaxFees] = useState<StringNumber>(); // max fees user will have to pay for the transaction
  const [bytes, setBytes] = useState<string>(''); // txhex ready to broadcast
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [overpayMultiplier, setOverpayMultiplier] = useState<number>(1);

  const onAllowClick = async () => {
    const id = args.id;

    setIsLoading(true);
    await new Promise((resolve) => setTimeout(resolve, 100)); // propagate

    try {
      const tx = getParamsTx();
      if (tx) {
        const e = new EvmWallet();
        const feeData = await e.getFeeData(network);
        let baseFee;
        try {
          baseFee = await e.getBaseFeePerGas(network);
        } catch (_) {
          baseFee = 0n;
        }
        const prepared = await e.prepareTransaction(tx, network, feeData, BigInt(overpayMultiplier));

        console.log('prepared transaction: ', prepared);

        // calculating fees
        console.log('feeData=', feeData);

        console.log('lastBaseFeePerGas=', baseFee.toString());
        console.log('feeData.maxFeePerGas=', feeData.maxFeePerGas?.toString());
        console.log('feeData.maxPriorityFeePerGas=', feeData.maxPriorityFeePerGas?.toString());
        console.log('feeData.gasPrice=', feeData.gasPrice?.toString());
        console.log('prepared.gasLimit=', prepared.gasLimit?.toString());
        console.log('prepared.value=', prepared.value);

        const calculatedMinFee = e.calculateMinFee(baseFee, prepared);
        const calculatedMaxFee = e.calculateMaxFee(prepared);

        setMinFees(calculatedMinFee);
        setMaxFees(calculatedMaxFee);

        const mnemonic = await askMnemonic();
        const bytes = await e.signTransaction(prepared, mnemonic, accountNumber);
        setBytes(bytes);
        BackgroundCaller.log('signed tx: ' + bytes);

        return;
      }

      // guard, we are not even supposed to display allow/deny buttons if we cant get params

      await Messenger.sendResponseToActiveTabsFromPopupToContentScript({
        for: 'webpage',
        id,
        error: {
          code: 4902,
          message: 'Cant get params',
        },
      });

      await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
      window.close();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const onDenyClick = async () => {
    const id = args.id;
    await Messenger.sendResponseToActiveTabsFromPopupToContentScript({ for: 'webpage', id, error: { code: 4001, message: 'User rejected the request.' } });

    await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
    window.close();
  };

  const getParamsTx = (): any | undefined => {
    try {
      const json = args.params;
      return json?.[0];
    } catch (_) {
      return undefined;
    }
  };

  const renderFees = () => {
    if (isLoading) return null;

    return (
      <div className="lz-card">
        {minFees && maxFees ? (
          <div className="lz-row action-fees">
            <span className="lz-row-label">Fees between</span>
            <span className="lz-row-value">
              <span className="action-amount">
                {formatBalance(minFees, getDecimalsByNetwork(network))} {getTickerByNetwork(network)}
              </span>{' '}
              and{' '}
              <span className="action-amount">
                {formatBalance(maxFees, getDecimalsByNetwork(network))} {getTickerByNetwork(network)}
              </span>
            </span>
          </div>
        ) : null}

        {!bytes ? (
          <div className="lz-row action-fee">
            <label className="lz-row-label" htmlFor="action-fee-priority">
              Fee priority:
            </label>
            <SelectFeeSlider
              id="action-fee-priority"
              defaultValue={overpayMultiplier}
              onChange={(v) => {
                setOverpayMultiplier(v);
              }}
            />
            <span className="action-fee-value">{overpayMultiplier}x</span>
          </div>
        ) : null}
      </div>
    );
  };

  const renderParams = () => {
    const params = getParamsTx();
    const isSmartContractInteraction = params?.data; // probably also need to check length of data so its not just 0x0
    if (params) {
      const isSendingValue = params?.value && hexToDec(params?.value) > 0;
      return (
        <>
          {params?.to || isSmartContractInteraction || isSendingValue ? (
            <div className="lz-card">
              {params?.to ? (
                <div className="lz-row">
                  <span className="lz-row-label">To:</span>
                  <span className="lz-row-value lz-mono">{params.to}</span>
                </div>
              ) : null}
              {isSmartContractInteraction ? <div className="lz-row action-note">(smart contract interaction)</div> : null}
              {isSendingValue ? (
                <div className="lz-row">
                  <span className="lz-row-label">Sending:</span>
                  <span className="lz-row-value">
                    {formatBalance(String(hexToDec(params?.value ?? 0)), getDecimalsByNetwork(network))} {getTickerByNetwork(network)}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {renderFees()}
          <pre className="lz-data action-data">{JSON.stringify(params, null, 2)}</pre>
        </>
      );
    } else {
      return (
        <>
          <p className="lz-alert">Error</p>
          {renderFees()}
        </>
      );
    }
  };

  const broadcastTransaction = async () => {
    try {
      const id = args.id;
      console.log('broadcasting', bytes);
      const e = new EvmWallet();

      const txid = await e.broadcastTransaction(network, bytes);

      console.log('broadcasted:', txid);
      if (typeof txid !== 'string') {
        throw new Error('Broadcast error: ' + JSON.stringify(txid));
      }

      await Messenger.sendResponseToActiveTabsFromPopupToContentScript({
        for: 'webpage',
        id,
        response: txid,
      });

      await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
      window.close();
    } catch (error: any) {
      setError(error.message);
    }
  };

  const renderFooter = () => {
    if (isLoading) {
      return <span className="lz-muted action-loading">Loading...</span>;
    }

    return (
      <>
        {error ? (
          <p className="lz-error lz-scroll action-error" role="alert">
            {error}
          </p>
        ) : null}

        {!bytes ? (
          <div className="lz-btn-pair">
            <WideButton onClick={() => onAllowClick()}>Allow</WideButton>
            <Button onClick={() => onDenyClick()}>Deny</Button>
          </div>
        ) : (
          <>
            <HodlButton onHold={broadcastTransaction}>
              <SendIcon />
              Hold to confirm send
            </HodlButton>

            <Button
              className="lz-btn--ghost"
              onClick={() => {
                setBytes('');
                setMinFees(undefined);
                setMaxFees(undefined);
              }}
            >
              Cancel
            </Button>
          </>
        )}
      </>
    );
  };

  return (
    <Screen title="Action required" showBackButton={false} bodyClassName="action-body" footer={renderFooter()}>
      <h2 className="lz-subtitle">Dapp wants to send transaction</h2>

      {args.from ? (
        <div className="action-origin">
          <Globe size={16} aria-hidden />
          <span className="action-origin-text">{args.from}</span>
        </div>
      ) : null}

      {renderParams()}
    </Screen>
  );
}
