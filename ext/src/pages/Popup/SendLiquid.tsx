import { AssetBalance, PrepareSendRequest, PrepareSendResponse } from '@breeztech/breez-sdk-liquid';
import { SendIcon } from 'lucide-react';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { BreezWallet, LBTC_ASSET_IDS } from '@shared/class/wallets/breez-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { formatBalance } from '@shared/modules/string-utils';
import { NETWORK_LIQUID, NETWORK_LIQUID_TESTNET } from '@shared/types/networks';
import { SendActions, SendAddress, SendAmount, SendError, SendField, SendLead, SendProgress, SendResult, SendRow, SendScreen, SendSection } from '../../components/send/SendParts';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, WideButton } from './DesignSystem';
import assert from 'assert';

import './Send.css';

const SendLiquid: React.FC = () => {
  const scanQr = useScanQR();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const network = useContext(NetworkContext).network as typeof NETWORK_LIQUID | typeof NETWORK_LIQUID_TESTNET;
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);

  const [address, setAddress] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [selectedAsset, setSelectedAsset] = useState<AssetBalance | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [isSending, setIsSending] = useState<boolean>(false);
  const [isSuccess, setIsSuccess] = useState<boolean>(false);
  const [prepareResult, setPrepareResult] = useState<PrepareSendResponse | null>(null);
  const [showConfirm, setShowConfirm] = useState<boolean>(false);

  const assetId = useMemo(() => {
    const paramAssetId = searchParams.get('assetId');
    if (paramAssetId) {
      return paramAssetId;
    } else if (network === NETWORK_LIQUID) {
      return LBTC_ASSET_IDS.mainnet;
    } else {
      return LBTC_ASSET_IDS.testnet;
    }
  }, [searchParams, network]);

  const getAssetName = (asset: AssetBalance): string => {
    return asset.ticker || asset.assetId.substring(0, 8) + '...';
  };

  useEffect(() => {
    const loadAssets = async () => {
      try {
        const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
        assert(wallet instanceof BreezWallet);
        const balances = await wallet.getAssetBalances();
        const asset = balances.find((asset) => asset.assetId === assetId);
        if (asset) {
          setSelectedAsset(asset);
        } else {
          setError(`Asset not found: ${assetId}`);
        }
      } catch (err: any) {
        console.error('Failed to load assets:', err);
        setError('Failed to load assets: ' + err.message);
      } finally {
        setIsLoading(false);
      }
    };

    loadAssets();
  }, [accountNumber, network, assetId]);

  const handleAmountChange = (text: string) => {
    const normalizedText = text.replace(',', '.');
    if (normalizedText === '' || /^\d*\.?\d*$/.test(normalizedText)) {
      setAmount(normalizedText);
      setError('');
    }
  };

  const handleAddressChange = (text: string) => {
    setAddress(text);
    setError('');
  };

  const validateInputs = (): boolean => {
    if (!address || address.trim() === '') {
      setError('Please enter a valid Liquid address');
      return false;
    }

    if (!amount || amount === '') {
      setError('Please enter an amount');
      return false;
    }

    if (!selectedAsset) {
      setError('Asset not available');
      return false;
    }

    const amountNum = parseFloat(amount);
    if (isNaN(amountNum) || amountNum <= 0) {
      setError('Please enter a valid amount');
      return false;
    }

    const balanceNum = selectedAsset.balanceSat;
    if (amountNum > balanceNum) {
      setError('Insufficient balance');
      return false;
    }

    return true;
  };

  const handleSend = async () => {
    if (!validateInputs() || !selectedAsset) {
      return;
    }

    setIsSending(true);
    setError('');

    try {
      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof BreezWallet);

      // Prepare the send payment
      const prepareRequest: PrepareSendRequest = {
        destination: address,
        amount: {
          type: 'asset',
          toAsset: selectedAsset.assetId,
          receiverAmount: parseFloat(amount),
        },
      };

      const prepareResponse = await wallet.prepareSendPayment(prepareRequest);
      setPrepareResult(prepareResponse);
      setShowConfirm(true);
    } catch (err: any) {
      console.error('Failed to prepare transaction:', err);
      setError('Failed to prepare transaction: ' + err.message);
    } finally {
      setIsSending(false);
    }
  };

  const handleConfirmSend = async () => {
    if (!prepareResult || !selectedAsset) {
      return;
    }

    setIsSending(true);
    setError('');

    try {
      await askMnemonic(); // verify password
      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof BreezWallet);
      await wallet.sendPayment({ prepareResponse: prepareResult });
      setIsSuccess(true);
    } catch (err: any) {
      console.error('Failed to send transaction:', err);
      setError('Failed to send transaction: ' + err.message);
    } finally {
      setIsSending(false);
      setShowConfirm(false);
    }
  };

  const handleScanQR = async () => {
    const scanned = await scanQr();
    if (scanned) {
      setAddress(scanned);
    }
  };

  if (isSuccess) {
    return (
      <SendScreen title="Send Liquid" showBackButton={false} footer={<WideButton onClick={() => navigate('/')}>Back to Wallet</WideButton>}>
        <SendResult tone="success" title="Sent!">
          <p className="lz-text">Your {selectedAsset?.ticker} are on their way</p>
        </SendResult>
      </SendScreen>
    );
  }

  if (isLoading) {
    return (
      <SendScreen title="Send Liquid">
        <SendProgress>Loading asset...</SendProgress>
      </SendScreen>
    );
  }

  if (showConfirm && prepareResult) {
    if (prepareResult.destination.type !== 'liquidAddress') {
      throw new Error('Invalid destination address');
    }

    return (
      <SendScreen
        title="Confirm Transaction"
        showBackButton={!isSending}
        footer={
          <SendActions>
            <HodlButton onHold={handleConfirmSend} disabled={isSending}>
              <SendIcon />
              {isSending ? 'Sending...' : 'Hold to send payment'}
            </HodlButton>
            <Button className="lz-btn--ghost" onClick={() => setShowConfirm(false)} disabled={isSending}>
              Cancel
            </Button>
          </SendActions>
        }
      >
        <SendSection title="Transaction Details">
          <SendRow label="Amount">
            {formatBalance(prepareResult.destination.addressData.amountSat!.toString(), 8, 8)} {selectedAsset?.ticker}
          </SendRow>
          <SendRow label="Fee">{formatBalance((prepareResult.feesSat || 0).toString(), 8, 8)} sats</SendRow>
        </SendSection>

        <SendSection title="To Address">
          <SendAddress value={prepareResult.destination.addressData.address} />
        </SendSection>
      </SendScreen>
    );
  }

  return (
    <SendScreen
      title="Send Liquid"
      showBackButton={!isSending}
      footer={
        <>
          {error ? <SendError>{error}</SendError> : null}
          <WideButton onClick={handleSend} disabled={isSending}>
            <SendIcon />
            {isSending ? 'Preparing...' : 'Prepare'}
          </WideButton>
        </>
      }
    >
      {selectedAsset && <SendLead title={`Sending ${getAssetName(selectedAsset)}`} note={selectedAsset.name ? `(${selectedAsset.name})` : undefined} />}

      <SendField label="Recipient Address" type="text" placeholder="Enter Liquid address" value={address} onChange={(event) => handleAddressChange(event.target.value)} onScan={handleScanQR} />

      <SendAmount
        label="Amount"
        type="text"
        placeholder={`Enter amount in ${selectedAsset?.ticker || ''}`}
        value={amount}
        onChange={(event) => handleAmountChange(event.target.value)}
        ticker={selectedAsset?.ticker}
        hint={
          selectedAsset ? (
            <>
              Available: {formatBalance(selectedAsset.balanceSat.toString(), 8, 8)} {selectedAsset.ticker}
            </>
          ) : undefined
        }
      />
    </SendScreen>
  );
};

export default SendLiquid;
