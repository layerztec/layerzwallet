import { ZapIcon } from 'lucide-react';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { SendActions, SendAmount, SendError, SendField, SendProgress, SendResult, SendRow, SendScreen, SendSection } from '../../components/send/SendParts';
import * as bolt11 from 'bolt11';
import * as bip21 from 'bip21';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { formatBalance } from '@shared/modules/string-utils';
import { NETWORK_ARK, NETWORK_BITCOIN, NETWORK_SPARK } from '@shared/types/networks';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, WideButton } from './DesignSystem';
import BigNumber from 'bignumber.js';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { TLightningWallet } from '@shared/types/TWallet';
import assert from 'assert';
import Lnurl, { LnurlPayServicePayload } from '@shared/class/lnurl';
import { convertMerchantQRToLightningAddress } from '@shared/modules/merchants';
import { walletSupportsLightning } from '@shared/class/wallets/interface-lightning-wallet';

import './Send.css';

export interface SendLightningProps {
  network: typeof NETWORK_SPARK | typeof NETWORK_ARK;
}

const maxFeePercent = 5; // hardcoded at the moment. might give user option to adjust later

const SendLightning: React.FC = () => {
  const location = useLocation();
  const { network } = location.state as SendLightningProps;
  const scanQr = useScanQR();
  const navigate = useNavigate();
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [invoice, setInvoice] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [sendState, setSendState] = useState<'idle' | 'preparing' | 'prepared' | 'sending' | 'success'>('idle');
  const [feeSats, setFeeSats] = useState<number | null>(null);
  const [amountToSend, setAmountToSend] = useState<string>('');
  const { accountNumber } = useContext(AccountNumberContext);
  const walletRef = useRef<TLightningWallet | null>(null);
  const [lnurl, setLnurl] = useState<Lnurl | undefined>();
  const [lnurlPayServicePayload, setLnurlPayServicePayload] = useState<{ [key: string]: LnurlPayServicePayload }>({});
  const [lnAddressAmountToSend, setLnAddressAmountToSend] = useState<string>('');

  const isPayingToLightningAddress = Boolean(lnurlPayServicePayload[invoice]);

  const onInvoiceInput = async (raw: string) => {
    const scanned = raw.trim().replace('lightning:', '').replace('LIGHTNING:', '');
    setInvoice(scanned);
    setError('');
    setLnurl(undefined);
    setLnAddressAmountToSend('');

    try {
      let invoice2use = scanned;
      const merchantLightningAddress = convertMerchantQRToLightningAddress({ qrContent: scanned, network: 'mainnet' });
      if (merchantLightningAddress) {
        invoice2use = merchantLightningAddress;
      }

      if (Lnurl.isLightningAddress(invoice2use)) {
        try {
          const ln = new Lnurl(invoice2use);
          const response = await ln.callLnurlPayService();
          console.log('response=', response);
          if (response) {
            setLnurl(ln);
            setLnurlPayServicePayload((prev) => ({ ...prev, [scanned]: response, [invoice2use]: response }));
            if (response.min && response.min === response.max) {
              setLnAddressAmountToSend(String(response.min));
            }
          }
          // ignore LN decode errors, otherwise it will throw while user is typing
        } catch (error: any) {
          console.log('Lightning Address error: ' + error.message);
          setError('Lightning Address error: ' + error.message);
        }
        return;
      }

      try {
        const bip21decoded = bip21.decode(invoice2use);
        // @ts-ignore lightning is a widely used bip21 extension
        if (bip21decoded?.options?.lightning) {
          // @ts-ignore
          const lnInv = bip21decoded.options.lightning as string;
          setInvoice(lnInv);
          // fallthrough to bolt11 decode below
        }
      } catch {}

      const decoded = bolt11.decode(invoice2use);
      setAmountToSend(decoded.satoshis ? String(decoded.satoshis) : '');

      if (!decoded.satoshis) {
        throw new Error('Could not determine payment amount from invoice');
      }

      const feeBN = new BigNumber(decoded.satoshis).dividedBy(100).multipliedBy(maxFeePercent).toNumber();
      setFeeSats(Math.max(Math.round(feeBN), 2));
      setError('');
    } catch (error: any) {
      setError(error.message);
    }
  };

  const handleQRScan = async () => {
    const scanned = await scanQr();
    if (scanned && scanned.trim()) {
      await onInvoiceInput(scanned.trim());
    }
  };

  // Initialize the wallet
  useEffect(() => {
    const initializeWallet = async () => {
      try {
        const w = await BackgroundCaller.lazyInitWallet(network, accountNumber);
        assert(walletSupportsLightning(w));
        walletRef.current = w;
      } catch (err) {
        console.error('Failed to initialize wallet:', err);
        setError('Failed to initialize wallet. Please try again.');
      }
    };

    initializeWallet();

    return () => {
      walletRef.current = null;
    };
  }, [network, accountNumber]);

  const prepareTransaction = async () => {
    setSendState('preparing');
    setError('');
    try {
      await askMnemonic(); // verify password

      setSendState('prepared');
    } catch (error: any) {
      console.error('Prepare transaction error:', error);
      setError(error.message);
      setSendState('idle');
    }
  };

  const prepareLightningAddressPayment = async () => {
    setSendState('preparing');
    setError('');
    try {
      assert(walletRef.current, 'Internal error: wallet not initialized');
      assert(lnurl && lnAddressAmountToSend && parseInt(lnAddressAmountToSend), 'Internal error: lnurl and amount to send not set');
      await askMnemonic();
      const bolt11payload = await lnurl.requestBolt11FromLnurlPayService(parseInt(lnAddressAmountToSend), 'LayerzWallet');
      if (bolt11payload && bolt11payload.pr) {
        setSendState('prepared');
        await onInvoiceInput(bolt11payload.pr);
      } else {
        throw new Error('Fetching invoice from LNURL service failed');
      }
    } catch (error: any) {
      console.error('Prepare lightning address payment error:', error);
      setError(error.message);
      setSendState('idle');
    }
  };

  const sendPayment = async () => {
    try {
      if (!walletRef.current) {
        throw new Error('Internal error: wallet not initialized');
      }

      setSendState('sending');
      await new Promise((r) => setTimeout(r, 200)); // propagate

      // Send payment
      const paymentResponse = await walletRef.current.payLightningInvoice(invoice, maxFeePercent);

      if (paymentResponse) {
        setSendState('success');
      } else {
        setSendState('idle');
        setError('Payment failed');
      }
    } catch (error: any) {
      console.error('Send payment error:', error);
      setError(error.message);
    }
  };

  const sendLightningAddressPayment = async () => {
    try {
      if (!walletRef.current) {
        throw new Error('Internal error: wallet not initialized');
      }
      assert(lnurl && lnAddressAmountToSend && parseInt(lnAddressAmountToSend), 'Internal error: lnurl and amount to send not set');
      setSendState('sending');
      await new Promise((r) => setTimeout(r, 200));
      if (invoice) {
        const paymentResponse = await walletRef.current.payLightningInvoice(invoice, maxFeePercent);
        if (paymentResponse) {
          setSendState('success');
        } else {
          setSendState('idle');
          setError('Payment failed');
        }
      }
    } catch (error: any) {
      console.error('Send lightning address payment error:', error);
      setError(error.message);
      setSendState('idle');
    }
  };

  const handleCancel = () => {
    setInvoice('');
    setError('');
    setLnurl(undefined);
    setLnurlPayServicePayload({});
    setLnAddressAmountToSend('');
    setSendState('idle');
  };

  if (sendState === 'success') {
    return (
      <SendScreen title="Send Lightning" network={network} showBackButton={false} footer={<WideButton onClick={() => navigate('/')}>Back to Wallet</WideButton>}>
        <SendResult tone="success" title="Payment on its way">
          <p className="lz-text">{amountToSend ? formatBalance(amountToSend, 8, 8) : ''} sats are on their way</p>
        </SendResult>
      </SendScreen>
    );
  }

  const canSend = isPayingToLightningAddress || Boolean(invoice && amountToSend);
  // Nothing to show under the body until there is an error, work in progress or a payment to send.
  const hasFooter = Boolean(error) || sendState !== 'idle' || canSend;

  return (
    <SendScreen
      title="Send Lightning"
      network={network}
      showBackButton={sendState !== 'sending'}
      footer={
        hasFooter ? (
          <>
            {error && <SendError>{error}</SendError>}

            {sendState === 'preparing' || sendState === 'sending' ? <SendProgress>loading...</SendProgress> : null}

            {isPayingToLightningAddress && sendState === 'idle' && (
              <WideButton onClick={prepareLightningAddressPayment}>
                <ZapIcon />
                Send
              </WideButton>
            )}

            {!isPayingToLightningAddress && sendState === 'idle' && invoice && amountToSend && (
              <WideButton data-testid="verify-payment-button" onClick={prepareTransaction}>
                <ZapIcon />
                Send
              </WideButton>
            )}

            {isPayingToLightningAddress && sendState === 'prepared' && (
              <SendActions>
                <HodlButton onHold={sendLightningAddressPayment}>
                  <ZapIcon />
                  Hold to send payment
                </HodlButton>
                <Button className="lz-btn--ghost" onClick={handleCancel}>
                  Cancel
                </Button>
              </SendActions>
            )}

            {!isPayingToLightningAddress && sendState === 'prepared' && (
              <SendActions>
                <HodlButton onHold={sendPayment}>
                  <ZapIcon />
                  Hold to send payment
                </HodlButton>
                <Button className="lz-btn--ghost" onClick={handleCancel}>
                  Cancel
                </Button>
              </SendActions>
            )}
          </>
        ) : undefined
      }
    >
      <SendField
        label="Lightning Invoice or Lightning Address"
        data-testid="lightning-invoice-input"
        type="text"
        placeholder="Lightning invoice or Lightning address here"
        onChange={(event) => onInvoiceInput(event.target.value)}
        value={invoice}
        onScan={handleQRScan}
      />

      {isPayingToLightningAddress && (
        <SendSection title="Paying to Lightning Address">
          {lnurlPayServicePayload[invoice].description ? (
            <SendRow label="Description" text>
              {lnurlPayServicePayload[invoice].description}
            </SendRow>
          ) : null}
          {lnurlPayServicePayload[invoice].min && lnurlPayServicePayload[invoice].max && (
            <SendAmount
              type="number"
              value={lnAddressAmountToSend}
              onChange={(e) => setLnAddressAmountToSend(e.target.value)}
              placeholder={`Enter amount between ${lnurlPayServicePayload[invoice].min} and ${lnurlPayServicePayload[invoice].max} sats`}
              disabled={!!lnurlPayServicePayload[invoice].fixed}
            />
          )}
        </SendSection>
      )}

      {!isPayingToLightningAddress && invoice && amountToSend && (
        <SendSection title="Payment Details">
          <SendRow label="Amount">
            {amountToSend ? formatBalance(amountToSend, getDecimalsByNetwork(NETWORK_BITCOIN)) : ''} {getTickerByNetwork(NETWORK_BITCOIN)}
          </SendRow>
          {feeSats !== null && <SendRow label="Fee">up to {feeSats} sats</SendRow>}
        </SendSection>
      )}
    </SendScreen>
  );
};

export default SendLightning;
