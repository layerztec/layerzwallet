import assert from 'assert';
import writeQR from '@paulmillr/qr';
import { ArrowDownRightIcon, ClipboardCopy } from 'lucide-react';
import React, { useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { rgbErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { detectRgbIncoming, RgbBalanceSnapshot, RgbIncoming, rgbReceiveParamsFromForm, snapshotRgbBalances } from '@shared/modules/rgb-screens';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRefreshRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';
import { formatExactAmount } from '@shared/modules/string-utils';
import { NETWORK_RGB, NETWORK_RGB_TESTNET } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';

import { RadialGradientScreen } from '../components/home/RadialGradientScreen';
import { WalletToolButton } from '../components/home/WalletToolButton';
import ScreenSendHeader from '../components/navigation/ScreenSendHeader';
import RgbBackupBanner from '../components/rgb/RgbBackupBanner';
import { ThemedText } from '../components/ThemedText';
import { BackgroundCaller } from '../modules/background-caller';
import { Input, Select } from './DesignSystem';
import './Home.css';

type ReceiveResult = {
  invoice: string;
  expirationTimestamp: number | null;
};

const ANY_ASSET = '__any__';

const qrGifDataUrl = (text: string) => {
  const gifBytes = writeQR(text, 'gif', { scale: text.length > 43 ? 4 : 7 });
  const blob = new Blob([new Uint8Array(gifBytes)], { type: 'image/gif' });
  return URL.createObjectURL(blob);
};

/** Receive an RGB asset: the desktop port of the extension's page. */
const ReceiveRgb: React.FC = () => {
  const navigate = useNavigate();
  // Set when the screen is opened for one asset.
  const presetAssetId: string | undefined = useLocation().state?.assetId;
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const refreshBackupStatus = useRefreshRgbBackupStatus();

  const [knownAssets, setKnownAssets] = useState<CachedTokenInfo[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string>(ANY_ASSET);
  const [amountStr, setAmountStr] = useState<string>('');
  const [showOptions, setShowOptions] = useState(false);
  // Starts true: the screen opens straight into making a request.
  const [isGenerating, setIsGenerating] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const [qrSrc, setQrSrc] = useState<string>('');
  const [copied, setCopied] = useState(false);

  const [received, setReceived] = useState<RgbIncoming | null>(null);
  const initialBalancesRef = useRef<RgbBalanceSnapshot | null>(null);
  const pollTimerRef = useRef<NodeJS.Timeout | number | null>(null);

  const isRgb = network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;

  // Load asset list for the dropdown.
  useEffect(() => {
    if (!isRgb) return;
    let cancelled = false;
    (async () => {
      try {
        const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
        if (cancelled) return;
        if (!(wallet instanceof RgbWallet)) return;
        await wallet.fetchTokenBalances();
        if (cancelled) return;
        setKnownAssets(wallet.getTokenBalances());
      } catch (e) {
        console.warn('failed to load asset list:', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [network, accountNumber, isRgb]);

  // Poll for incoming asset delta after invoice is generated.
  useEffect(() => {
    if (!result || !isRgb) return;
    let cancelled = false;
    (async () => {
      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      if (cancelled || !(wallet instanceof RgbWallet)) return;
      await wallet.fetchTokenBalances();
      if (cancelled) return;
      initialBalancesRef.current = snapshotRgbBalances(wallet.getTokenBalances());

      // Stays on after the transfer shows up: it is "incoming" until its confirmation, then the card turns to "received".
      let shown: RgbIncoming | undefined;
      const tick = async () => {
        const w = await BackgroundCaller.lazyInitWallet(network, accountNumber);
        if (cancelled || !(w instanceof RgbWallet)) return;
        await w.fetchTokenBalances();
        if (cancelled || !initialBalancesRef.current) return;
        const next = detectRgbIncoming(initialBalancesRef.current, w.getTokenBalances(), shown);
        if (!next || next === shown) return;
        shown = next;
        setReceived(next);
        if (next.confirmed && pollTimerRef.current) {
          clearInterval(pollTimerRef.current as number);
          pollTimerRef.current = null;
        }
      };
      pollTimerRef.current = setInterval(tick, 4_000);
    })();
    return () => {
      cancelled = true;
      if (pollTimerRef.current) clearInterval(pollTimerRef.current as number);
      pollTimerRef.current = null;
    };
  }, [result, network, accountNumber, isRgb]);

  // Render QR whenever we get a new invoice. Revoke the previous object URL on change/unmount: createObjectURL pins
  // the Blob for the page's lifetime otherwise.
  useEffect(() => {
    if (!result?.invoice) return;
    const url = qrGifDataUrl(result.invoice);
    setQrSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);

  // Receive opens on a ready QR code: a request for any asset and any amount is made right away, and the options
  // below it are only for narrowing it. A request is for one payment; one that is still open is shown again.
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current || !isRgb) return;
    startedRef.current = true;
    // No cancel-on-cleanup here: the ref lets this run once, so a cleanup that dropped the result would leave the screen loading for good.
    (async () => {
      try {
        const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
        assert(wallet instanceof RgbWallet, 'Wallet is not an RgbWallet');
        // A request can name only an asset the wallet already knows: while it does not know the preset one, the request
        // stays open to any asset.
        let assetId: string | undefined;
        if (presetAssetId) {
          await wallet.ensureTokenBalancesLoaded();
          if (wallet.getTokenBalances().some((t) => t.id === presetAssetId)) assetId = presetAssetId;
        }
        if (assetId) setSelectedAssetId(assetId);
        const r = await wallet.requestReceive(assetId ? { assetId } : {});
        setResult({ invoice: r.invoice, expirationTimestamp: r.expirationTimestamp });
      } catch (e: any) {
        console.warn('requestReceive failed:', e);
        setError(rgbErrorText(e, 'Could not create a payment request'));
      } finally {
        setIsGenerating(false);
        refreshBackupStatus();
      }
    })();
  }, [network, accountNumber, isRgb, presetAssetId, refreshBackupStatus]);

  const wrapPage = (title: string, content: React.ReactNode) => (
    <RadialGradientScreen network={network} className="home-screen">
      <ScreenSendHeader network={network} title={title} onBackPress={() => navigate('/home')} />
      <div className="home-subpage-shell home-subpage-shell--scroll">{content}</div>
    </RadialGradientScreen>
  );

  if (!isRgb) return wrapPage('Receive', <p style={{ color: '#ff8a8a' }}>Switch to an RGB network to receive assets.</p>);

  // With the form: a request for what it says. Without: one for any asset and any amount.
  const generate = async (form?: { amount: string; assetId: string | null }) => {
    setError(null);
    setIsGenerating(true);
    try {
      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof RgbWallet, 'Wallet is not an RgbWallet');
      const built = form ? await rgbReceiveParamsFromForm(wallet, form) : { params: {} };
      // The list the amount was read against, so that an answer which asks to choose an asset comes with the choice.
      if ('shown' in built && built.shown) {
        setKnownAssets(built.shown.assets);
        setSelectedAssetId(built.shown.assetId ?? ANY_ASSET);
      }
      if ('error' in built) return setError(built.error);
      const r = await wallet.requestReceive(built.params);
      setResult({ invoice: r.invoice, expirationTimestamp: r.expirationTimestamp });
    } catch (e: any) {
      console.warn('requestReceive failed:', e);
      setError(rgbErrorText(e, 'Could not create a payment request'));
    } finally {
      setIsGenerating(false);
      refreshBackupStatus();
    }
  };

  const applyOptions = () => void generate({ amount: amountStr, assetId: selectedAssetId === ANY_ASSET ? null : selectedAssetId });

  const copyInvoice = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.invoice);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Success card — incoming token detected.
  if (received) {
    const display = formatExactAmount(received.delta, received.decimals);
    return wrapPage(
      received.confirmed ? 'Received' : 'Incoming',
      <div style={{ position: 'relative' }}>
        <div style={{ textAlign: 'center', padding: '20px' }} data-testid={received.confirmed ? 'rgb-received-confirmed' : 'rgb-received-pending'}>
          <div style={{ color: received.confirmed ? '#4CAF50' : '#E0A800', fontSize: '48px', marginBottom: '20px' }}>{received.confirmed ? '✓' : '…'}</div>
          <h2 style={{ color: received.confirmed ? '#4CAF50' : '#E0A800', marginBottom: '15px' }}>
            <ThemedText type="headline">
              +{display} {received.symbol}
            </ThemedText>
          </h2>
          <div style={{ color: 'rgba(255,255,255,0.7)', fontSize: '14px', marginBottom: '15px' }}>{received.name}</div>
          {!received.confirmed ? (
            <div style={{ color: 'rgba(255,255,255,0.7)', fontSize: '14px', marginBottom: '15px' }}>Waiting for one confirmation, about 10 minutes. You can spend it after that.</div>
          ) : null}
          <WalletToolButton block onClick={() => navigate('/home')}>
            Back to Wallet
          </WalletToolButton>
        </div>
      </div>
    );
  }

  const selectedAsset = selectedAssetId === ANY_ASSET ? (knownAssets.length === 1 ? knownAssets[0] : undefined) : knownAssets.find((asset) => asset.id === selectedAssetId);
  const linkStyle: React.CSSProperties = {
    background: 'none',
    border: 'none',
    color: 'rgba(255,255,255,0.85)',
    textDecoration: 'underline',
    cursor: 'pointer',
    fontSize: 14,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  };

  return wrapPage(
    'Receive',
    <div style={{ position: 'relative' }}>
      {/* A request is shown also when its backup did not go through: it must not be shown without saying so. Once the
          notice has reopened the wallet or replaced it with its cloud copy, the request on screen may be unknown to
          it, and an error from before is over: ask the wallet again, for what the form shows. */}
      <RgbBackupBanner
        onRecovered={() => {
          setResult(null);
          applyOptions();
        }}
      />

      {/* The box takes the size of the code: a request is several times longer than an address, and its code is larger than the 200px placeholder. */}
      <div
        data-testid="ReceiveRgb.QrBox"
        style={{
          width: 'fit-content',
          minWidth: '200px',
          minHeight: '200px',
          backgroundColor: '#e0e0e0',
          margin: '12px auto 0',
          borderRadius: '10px',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          color: '#555',
        }}
      >
        {result && qrSrc ? <img src={qrSrc} alt="payment request qr" data-testid="ReceiveRgb.Qr" style={{ display: 'block' }} /> : isGenerating ? 'Preparing…' : null}
      </div>

      {result ? (
        <>
          <div
            data-testid="ReceiveRgb.Invoice"
            style={{
              wordBreak: 'break-all',
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid rgba(255,255,255,0.18)',
              borderRadius: 8,
              padding: 10,
              margin: '15px 0',
              fontFamily: 'monospace',
              fontSize: 11,
              color: 'white',
            }}
          >
            {result.invoice}
          </div>

          <WalletToolButton block onClick={copyInvoice} data-testid="ReceiveRgb.Copy">
            <ClipboardCopy size={16} /> {copied ? 'Copied!' : 'Copy request'}
          </WalletToolButton>

          <p style={{ color: 'rgba(255,255,255,0.7)', fontSize: 13, lineHeight: '18px' }}>
            Show this code to the sender or send them the request. It works for one payment
            {result.expirationTimestamp ? ` and expires ${new Date(result.expirationTimestamp * 1000).toLocaleString()}` : ''}.
          </p>
        </>
      ) : null}

      {error ? (
        <div style={{ color: '#ff8a8a', width: '100%', margin: '15px 0' }} data-testid="ReceiveRgb.Error">
          <span style={{ fontSize: 16 }}>{error}</span>
        </div>
      ) : null}

      {!result && !isGenerating ? (
        <WalletToolButton block onClick={() => generate()} data-testid="ReceiveRgb.Retry">
          Try again
        </WalletToolButton>
      ) : null}

      {result && !showOptions ? (
        <div style={{ textAlign: 'center', marginBottom: 12 }}>
          <button onClick={() => setShowOptions(true)} style={linkStyle} data-testid="ReceiveRgb.Options">
            Set amount
          </button>
        </div>
      ) : null}

      {result && showOptions ? (
        <>
          {knownAssets.length > 1 ? (
            <div style={{ textAlign: 'left', marginTop: 16 }}>
              <b style={{ color: 'white' }}>Asset</b>
              <div style={{ marginBottom: 10 }}></div>
              <Select value={selectedAssetId} onChange={(e) => setSelectedAssetId(e.target.value)} data-testid="ReceiveRgb.AssetSelect">
                <option value={ANY_ASSET}>Any</option>
                {knownAssets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.symbol || a.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          <div style={{ textAlign: 'left', marginTop: 16 }}>
            <b style={{ color: 'white' }}>Amount{selectedAsset ? ` (${selectedAsset.symbol || selectedAsset.name})` : ''}</b>
            <div style={{ marginBottom: 10 }}></div>
            <Input type="text" inputMode="decimal" placeholder="Any amount" value={amountStr} onChange={(e) => setAmountStr(e.target.value.replace(/[^0-9.,]/g, ''))} data-testid="ReceiveRgb.Amount" />
          </div>

          <div style={{ margin: '16px 0' }}>
            <WalletToolButton block onClick={applyOptions} disabled={isGenerating} data-testid="ReceiveRgb.Submit">
              {isGenerating ? 'Updating…' : 'Update request'}
            </WalletToolButton>
          </div>
        </>
      ) : null}

      {result ? (
        <WalletToolButton block onClick={() => navigate('/home')}>
          Done
        </WalletToolButton>
      ) : null}

      <div style={{ textAlign: 'center', marginTop: 16 }}>
        <button onClick={() => navigate('/receive')} style={linkStyle} data-testid="ReceiveRgb.SatsLink">
          <ArrowDownRightIcon size={16} /> Receive sats instead
        </button>
      </div>
    </div>
  );
};

export default ReceiveRgb;
