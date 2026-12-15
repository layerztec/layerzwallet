import { LoaderCircleIcon, Scan, ZapIcon } from 'lucide-react';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ThemedText } from '../../components/ThemedText';
import * as bolt11 from 'bolt11';
import * as bip21 from 'bip21';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { formatBalance } from '@shared/modules/string-utils';
import { NETWORK_ARK, NETWORK_BITCOIN, NETWORK_SPARK } from '@shared/types/networks';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, Input, WideButton } from './DesignSystem';
import BigNumber from 'bignumber.js';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { TLightningWallet } from '@shared/types/TWallet';
import assert from 'assert';
import Lnurl, { LnurlPayServicePayload } from '@shared/class/lnurl';
import { convertMerchantQRToLightningAddress } from '@shared/modules/merchants';
import { lightningQuoteWallet, quotesLightningSends, walletSupportsLightning } from '@shared/class/wallets/interface-lightning-wallet';
import { LightningQuoteExpiredError, LightningRefusal, type LightningSendQuote } from '@shared/class/wallets/arkade-lightning';

export interface SendLightningProps {
  network: typeof NETWORK_SPARK | typeof NETWORK_ARK;
}

const maxFeePercent = 5; // hardcoded at the moment. might give user option to adjust later

/** What the invoice field holds, without a `lightning:` prefix. A quote is only good for exactly this text. */
const normalizeInvoiceInput = (raw: string) => raw.trim().replace('lightning:', '').replace('LIGHTNING:', '');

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
  // Arkade sends are quoted after the password check, so the fee shown is the one charged
  const quotesSends = quotesLightningSends(network);
  const [quote, setQuote] = useState<LightningSendQuote | undefined>();
  const [quoteState, setQuoteState] = useState<'idle' | 'quoting' | 'failed'>('idle');
  const [canRetryQuote, setCanRetryQuote] = useState(false);
  const [quoteRefreshed, setQuoteRefreshed] = useState(false);
  // The invoice a quote, or a prepare in progress, belongs to; '' when none. Editing the field clears it.
  const quotedInvoiceRef = useRef('');

  const isPayingToLightningAddress = Boolean(lnurlPayServicePayload[invoice]);

  const onInvoiceInput = async (raw: string) => {
    const scanned = normalizeInvoiceInput(raw);
    if (scanned !== quotedInvoiceRef.current && sendState !== 'sending') {
      // another invoice than the one prepared and quoted: drop the quote and start over
      quotedInvoiceRef.current = '';
      setQuote(undefined);
      setQuoteState('idle');
      setCanRetryQuote(false);
      setQuoteRefreshed(false);
      setSendState((state) => (state === 'preparing' || state === 'prepared' ? 'idle' : state));
    }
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
      setFeeSats(quotesSends ? null : Math.max(Math.round(feeBN), 2));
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

  /** Quote `invoiceToQuote` and show its fee. A refusal has no retry; a quote that failed has one. */
  const requestQuote = async (invoiceToQuote: string) => {
    const quoting = lightningQuoteWallet(network, walletRef.current);
    if (!quoting) return;
    quotedInvoiceRef.current = invoiceToQuote;
    setQuote(undefined);
    setQuoteState('quoting');
    setCanRetryQuote(false);
    setError('');
    try {
      const quoted = await quoting.quoteLightningInvoice(invoiceToQuote, maxFeePercent);
      // the field changed while we asked: this quote is for another invoice
      if (quotedInvoiceRef.current !== invoiceToQuote) return;
      setQuote(quoted);
      setQuoteState('idle');
    } catch (error: any) {
      if (quotedInvoiceRef.current !== invoiceToQuote) return;
      console.error('Quote error:', error);
      setCanRetryQuote(!(error instanceof LightningRefusal));
      setQuoteState('failed');
      setError(error.message);
    }
  };

  const retryQuote = () => {
    setQuoteRefreshed(false);
    requestQuote(quotedInvoiceRef.current);
  };

  const prepareTransaction = async () => {
    setSendState('preparing');
    setError('');
    setQuoteRefreshed(false);
    const target = invoice;
    quotedInvoiceRef.current = target;
    try {
      await askMnemonic(); // verify password
      if (quotedInvoiceRef.current !== target) return; // the field was edited meanwhile

      setSendState('prepared');
      await requestQuote(invoice);
    } catch (error: any) {
      console.error('Prepare transaction error:', error);
      setError(error.message);
      setSendState('idle');
    }
  };

  const prepareLightningAddressPayment = async () => {
    setSendState('preparing');
    setError('');
    const target = invoice;
    quotedInvoiceRef.current = target;
    try {
      assert(walletRef.current, 'Internal error: wallet not initialized');
      assert(lnurl && lnAddressAmountToSend && parseInt(lnAddressAmountToSend), 'Internal error: lnurl and amount to send not set');
      await askMnemonic();
      setQuoteRefreshed(false);
      const bolt11payload = await lnurl.requestBolt11FromLnurlPayService(parseInt(lnAddressAmountToSend), 'LayerzWallet');
      if (quotedInvoiceRef.current !== target) return; // the field was edited meanwhile
      if (bolt11payload && bolt11payload.pr) {
        const fetched = normalizeInvoiceInput(bolt11payload.pr);
        quotedInvoiceRef.current = fetched; // the invoice now on screen is the one to quote
        setSendState('prepared');
        await onInvoiceInput(fetched);
        await requestQuote(fetched);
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

      if (await payQuotedOrInvoice(walletRef.current)) {
        setSendState('success');
      } else {
        setSendState('idle');
        setError('Payment failed');
      }
    } catch (error: any) {
      if (await refreshExpiredQuote(error)) return;
      console.error('Send payment error:', error);
      setError(error.message);
    }
  };

  /** The quote on screen when the wallet quotes, else the invoice with the fee ceiling. */
  const payQuotedOrInvoice = (wallet: TLightningWallet) => {
    const quoting = lightningQuoteWallet(network, wallet);
    if (!quoting) return wallet.payLightningInvoice(invoice, maxFeePercent);
    // never pay a quote for an invoice other than the one on screen
    if (!quote || quotedInvoiceRef.current !== invoice) throw new Error('The invoice changed. Check the details and send again.');
    return quoting.payLightningQuote(quote.quoteId);
  };

  /** An expired quote: show the new fee and wait for another hold. `true` when it was one. */
  const refreshExpiredQuote = async (error: unknown) => {
    if (!(error instanceof LightningQuoteExpiredError)) return false;
    setSendState('prepared');
    setQuoteRefreshed(true);
    await requestQuote(quotedInvoiceRef.current);
    return true;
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
        const paymentResponse = await payQuotedOrInvoice(walletRef.current);
        if (paymentResponse) {
          setSendState('success');
        } else {
          setSendState('idle');
          setError('Payment failed');
        }
      }
    } catch (error: any) {
      if (await refreshExpiredQuote(error)) return;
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
    quotedInvoiceRef.current = '';
    setQuote(undefined);
    setQuoteState('idle');
    setCanRetryQuote(false);
    setQuoteRefreshed(false);
    setSendState('idle');
  };

  if (sendState === 'success') {
    return (
      <div style={{ textAlign: 'center', padding: '20px' }}>
        <div style={{ color: '#4CAF50', fontSize: '48px', marginBottom: '20px' }}>✓</div>
        <h2 style={{ color: '#4CAF50', marginBottom: '15px' }}>
          <ThemedText type="headline">Payment on its way</ThemedText>
        </h2>
        <p style={{ color: '#666', marginBottom: '20px' }}>
          <ThemedText>{amountToSend ? formatBalance(amountToSend, 8, 8) : ''} sats are on their way</ThemedText>
        </p>
        <WideButton onClick={() => navigate('/')}>
          <ThemedText>Back to Wallet</ThemedText>
        </WideButton>
      </div>
    );
  }

  return (
    <div>
      <ThemedText type="headline">Send Lightning</ThemedText>
      <div style={{ textAlign: 'left' }}>
        <ThemedText type="defaultSemiBold">Lightning Invoice or Lightning Address</ThemedText>
        <div style={{ marginBottom: '10px' }}></div>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <Input
            data-testid="lightning-invoice-input"
            type="text"
            placeholder="Lightning invoice or Lightning address here"
            onChange={(event) => onInvoiceInput(event.target.value)}
            value={invoice}
            style={{ flexGrow: 1, marginRight: '10px' }}
          />
          <Button
            style={{
              marginBottom: '10px',
              marginLeft: '5px',
              border: '1px solid #282c34',
              borderRadius: '5px',
              width: '50px',
              height: '40px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: 'white',
              color: 'black',
              cursor: 'pointer',
              paddingLeft: '25px',
            }}
            onClick={handleQRScan}
          >
            <Scan />
          </Button>
        </div>
      </div>

      <br />
      <div style={{ width: '100%' }}>
        {error && (
          <div style={{ color: 'red', width: '100%', marginBottom: '15px' }}>
            <span style={{ fontSize: 16 }}>{error}</span>
          </div>
        )}

        {sendState === 'preparing' || sendState === 'sending' ? <span>loading...</span> : null}

        {isPayingToLightningAddress && (
          <div style={{ backgroundColor: '#f5f5f5', borderRadius: '8px', padding: '16px', marginBottom: '20px' }}>
            <h3 style={{ marginTop: 0, marginBottom: '15px' }}>Paying to Lightning Address</h3>
            {lnurlPayServicePayload[invoice].description ? (
              <div style={{ marginBottom: '10px' }}>
                <span>Description: </span>
                <strong>{lnurlPayServicePayload[invoice].description}</strong>
              </div>
            ) : null}
            {lnurlPayServicePayload[invoice].min && lnurlPayServicePayload[invoice].max && (
              <Input
                type="number"
                value={lnAddressAmountToSend}
                onChange={(e) => setLnAddressAmountToSend(e.target.value)}
                placeholder={`Enter amount between ${lnurlPayServicePayload[invoice].min} and ${lnurlPayServicePayload[invoice].max} sats`}
                disabled={!!lnurlPayServicePayload[invoice].fixed}
              />
            )}
          </div>
        )}

        {!isPayingToLightningAddress && invoice && amountToSend && (
          <div style={{ backgroundColor: '#f5f5f5', borderRadius: '8px', padding: '16px', marginBottom: '20px' }}>
            <h3 style={{ marginTop: 0, marginBottom: '15px' }}>Payment Details</h3>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span>Amount:</span>
              <strong>
                {amountToSend ? formatBalance(amountToSend, getDecimalsByNetwork(NETWORK_BITCOIN)) : ''} {getTickerByNetwork(NETWORK_BITCOIN)}
              </strong>
            </div>
            {feeSats !== null && (
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Fee:</span>
                <strong>up to {feeSats} sats</strong>
              </div>
            )}
            {quotesSends && quote && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <span>Fee:</span>
                  <strong data-testid="lightning-quote-fee">{quote.feeSat} sats</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Total:</span>
                  <strong>
                    {formatBalance(String(quote.totalSat), getDecimalsByNetwork(NETWORK_BITCOIN))} {getTickerByNetwork(NETWORK_BITCOIN)}
                  </strong>
                </div>
              </>
            )}
            {quotesSends && quoteState === 'quoting' && (
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Fee:</span>
                <LoaderCircleIcon size={16} style={{ animation: 'spin 1s linear infinite' }} data-testid="lightning-quote-loading" />
              </div>
            )}
            {quotesSends && quoteRefreshed && quote && <div style={{ marginTop: '8px' }}>The quote expired. The fee is updated: hold to send again.</div>}
          </div>
        )}

        {isPayingToLightningAddress && sendState === 'idle' && (
          <WideButton onClick={prepareLightningAddressPayment} style={{ backgroundColor: '#FF9500' }}>
            <ZapIcon />
            <ThemedText>Send</ThemedText>
          </WideButton>
        )}

        {!isPayingToLightningAddress && sendState === 'idle' && invoice && amountToSend && (
          <WideButton data-testid="verify-payment-button" onClick={prepareTransaction} style={{ backgroundColor: '#FF9500' }}>
            <ZapIcon />
            <ThemedText>Send</ThemedText>
          </WideButton>
        )}

        {isPayingToLightningAddress && sendState === 'prepared' && (
          <div>
            {(!quotesSends || quote) && (
              <HodlButton onHold={sendLightningAddressPayment} style={{ backgroundColor: '#FF9500' }}>
                <ZapIcon />
                <ThemedText>Hold to send payment</ThemedText>
              </HodlButton>
            )}
            {quotesSends && canRetryQuote && (
              <WideButton data-testid="retry-quote-button" onClick={retryQuote} style={{ backgroundColor: '#FF9500' }}>
                <ThemedText>Try again</ThemedText>
              </WideButton>
            )}
            <button
              onClick={handleCancel}
              style={{
                background: 'none',
                border: 'none',
                color: 'gray',
                textDecoration: 'underline',
                cursor: 'pointer',
                fontSize: '16px',
                marginTop: '10px',
              }}
            >
              <ThemedText>Cancel</ThemedText>
            </button>
          </div>
        )}

        {!isPayingToLightningAddress && sendState === 'prepared' && (
          <div>
            {(!quotesSends || quote) && (
              <HodlButton onHold={sendPayment} style={{ backgroundColor: '#FF9500' }}>
                <ZapIcon />
                <ThemedText>Hold to send payment</ThemedText>
              </HodlButton>
            )}
            {quotesSends && canRetryQuote && (
              <WideButton data-testid="retry-quote-button" onClick={retryQuote} style={{ backgroundColor: '#FF9500' }}>
                <ThemedText>Try again</ThemedText>
              </WideButton>
            )}

            <button
              onClick={handleCancel}
              style={{
                background: 'none',
                border: 'none',
                color: 'gray',
                textDecoration: 'underline',
                cursor: 'pointer',
                fontSize: '16px',
                marginTop: '10px',
              }}
            >
              <ThemedText>Cancel</ThemedText>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default SendLightning;
