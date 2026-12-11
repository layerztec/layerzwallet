import assert from 'assert';
import BigNumber from 'bignumber.js';
import { Scan, SendIcon } from 'lucide-react';
import React, { useContext, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { RGB_SEND_STATE_TEXT, useRgbSendState } from '@shared/hooks/useRgbSendState';
import { getTickerByNetwork } from '@shared/models/network-getters';
import { formatBalance } from '@shared/modules/string-utils';
import { NETWORK_RGB, NETWORK_RGB_TESTNET } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';

import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { useScanQR } from '../../hooks/ScanQrContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { Button, HodlButton, Input, Select, WideButton } from './DesignSystem';

enum Step {
  Init,
  Loading,
  Prepared,
  Sending,
  Sent,
}

type DecodedInvoiceState = {
  isInvoice: true;
  token: CachedTokenInfo;
  amountBase: bigint; // amount in base units: the request's own, or typed by the user
};

// What a pasted request leaves open, for the user to fill in before Continue.
type InvoiceGaps = {
  amount: boolean;
  assets: CachedTokenInfo[]; // empty when the request names its asset
};

type DecodedTaprootState = {
  isInvoice: false;
  amountSats: number;
};

const SendRgb: React.FC = () => {
  const scanQr = useScanQR();
  const navigate = useNavigate();
  // Set when the screen is opened to send one asset from another layer (USDT).
  const presetAssetId: string | undefined = useLocation().state?.assetId;
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);

  const [recipient, setRecipient] = useState<string>('');
  const [amountStr, setAmountStr] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [step, setStep] = useState<Step>(Step.Init);
  const [txid, setTxid] = useState<string>('');
  const [sentAssetId, setSentAssetId] = useState<string>('');
  const [vanillaSatBalance, setVanillaSatBalance] = useState<number | null>(null);
  const [gaps, setGaps] = useState<InvoiceGaps | null>(null);
  const [assetId, setAssetId] = useState<string>('');
  const decoded = useRef<DecodedInvoiceState | DecodedTaprootState | null>(null);
  const walletRef = useRef<RgbWallet | null>(null);
  const sendState = useRgbSendState(() => walletRef.current, sentAssetId, txid);

  const isRgb = network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;

  if (!isRgb) {
    return (
      <div>
        <h2>Send</h2>
        <p style={{ color: '#ff8a8a' }}>Switch to an RGB network to send RGB assets or tBTC.</p>
      </div>
    );
  }

  const looksLikeInvoice = (s: string) => s.startsWith('rgb:') || s.startsWith('utxob:');

  const prepare = async () => {
    setError('');
    setStep(Step.Loading);
    try {
      const trimmed = recipient.trim();
      assert(trimmed, 'Recipient is required');
      assert(RgbWallet.isAddressValid(trimmed), 'Invalid address or invoice');

      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof RgbWallet, 'Wallet is not an RgbWallet');
      walletRef.current = wallet;

      if (looksLikeInvoice(trimmed)) {
        const d = await wallet.decodeInvoice(trimmed);
        assert(d, 'Could not decode invoice');
        await wallet.fetchTokenBalances();
        const tokens = wallet.getTokenBalances();
        assert(!d.expirationTimestamp || d.expirationTimestamp * 1000 > Date.now(), 'This payment request has expired. Ask the receiver for a new one.');
        assert(tokens.length, 'This wallet holds no assets to send.');
        const requested = d.assetId ? tokens.find((t) => t.id === d.assetId) : undefined;
        assert(!d.assetId || requested, 'This request asks for an asset this wallet does not hold.');
        const hasAmount = typeof d.amount === 'number' && d.amount > 0;

        // A request may leave the asset, the amount or both to the sender
        // (our own Receive screen makes such requests by default). Ask for
        // what is missing, then come back here on the next Continue.
        const preset = presetAssetId ? tokens.find((t) => t.id === presetAssetId) : undefined;
        assert(!presetAssetId || preset, 'This wallet holds none of this asset to send.');
        assert(!preset || !requested || requested.id === preset.id, 'This request asks for a different asset.');
        const matched = requested ?? preset ?? (tokens.length === 1 ? tokens[0] : tokens.find((t) => t.id === assetId));
        if (!matched || (!hasAmount && !amountStr.trim())) {
          setGaps({ amount: !hasAmount, assets: d.assetId || preset || tokens.length === 1 ? [] : tokens });
          if (!matched) setAssetId(tokens[0].id);
          setStep(Step.Init);
          return;
        }

        let amountBase: bigint;
        if (hasAmount) {
          amountBase = BigInt(d.amount!);
        } else {
          const typed = new BigNumber(amountStr.trim().replace(',', '.')).shiftedBy(matched.decimals);
          assert(typed.isFinite() && typed.gt(0), 'Enter an amount above zero');
          assert(typed.isInteger(), matched.decimals ? `This asset has at most ${matched.decimals} decimal places` : 'This asset has no decimal places');
          amountBase = BigInt(typed.toFixed(0));
        }
        assert(new BigNumber(matched.balance ?? '0').gte(amountBase.toString()), `Not enough ${matched.symbol || matched.name}`);

        decoded.current = { isInvoice: true, token: matched, amountBase };
      } else {
        // Taproot tBTC send — require an amount field from the user.
        const n = Number(amountStr);
        assert(!isNaN(n) && n > 0, 'Amount must be a positive number');
        const sats = new BigNumber(amountStr).multipliedBy(new BigNumber(10).pow(8)).toNumber();
        assert(Number.isInteger(sats) && sats > 0, 'Amount must be a positive integer in sats');

        const balance = await wallet.getOffchainBalance();
        setVanillaSatBalance(balance);
        assert(sats <= balance, `Not enough vanilla sats (have ${balance})`);

        decoded.current = { isInvoice: false, amountSats: sats };
      }

      await askMnemonic();
      setStep(Step.Prepared);
    } catch (e: any) {
      setError(e?.message ?? 'Failed to prepare transaction');
      setStep(Step.Init);
    }
  };

  const broadcast = async () => {
    setStep(Step.Sending);
    setError('');
    try {
      const wallet = walletRef.current;
      const d = decoded.current;
      assert(wallet, 'Internal error: wallet missing');
      assert(d, 'Internal error: nothing prepared');

      let id: string;
      if (d.isInvoice) {
        id = await wallet.transferToken(d.token.id, d.amountBase, recipient.trim());
      } else {
        id = await wallet.pay(recipient.trim(), d.amountSats);
      }
      assert(id, 'Transaction failed');
      setTxid(id);
      setSentAssetId(d.isInvoice ? d.token.id : '');
      setStep(Step.Sent);
    } catch (e: any) {
      // A post-broadcast backup failure carries the txid (see
      // RgbWallet.criticalBackupAfterBroadcast). The transaction is ALREADY on
      // the network — returning to Prepared here would re-enable Confirm and a
      // second tap would broadcast a second payment.
      if (e?.txid) {
        setTxid(e.txid);
        setSentAssetId(decoded.current?.isInvoice ? decoded.current.token.id : '');
        setError('Sent, but cloud backup failed — it will retry on the next wallet change.');
        setStep(Step.Sent);
        return;
      }
      setError(e?.message ?? 'Send failed');
      setStep(Step.Prepared);
    }
  };

  if (step === Step.Sent) {
    const sent = RGB_SEND_STATE_TEXT[sendState];
    const color = sendState === 'failed' ? '#FF6B6B' : sendState === 'waiting_receiver' ? '#E0A800' : '#4CAF50';
    return (
      <div style={{ textAlign: 'center', padding: '20px' }} data-testid={`rgb-send-state-${sendState}`}>
        <div style={{ color, fontSize: 48, marginBottom: 20 }}>{sendState === 'failed' ? '✕' : sendState === 'waiting_receiver' ? '…' : '✓'}</div>
        <h2 style={{ color, marginBottom: 15 }}>{sent.title}</h2>
        <p style={{ color: '#ccc', marginBottom: 6 }}>{sent.text}</p>
        {error ? <p style={{ color: '#ffb86b', fontSize: 12, marginBottom: 6 }}>{error}</p> : null}
        {txid ? <p style={{ color: '#888', fontSize: 12, wordBreak: 'break-all', marginBottom: 18 }}>txid: {txid}</p> : null}
        <WideButton onClick={() => navigate('/')}>Back to Wallet</WideButton>
      </div>
    );
  }

  const isInvoiceMode = looksLikeInvoice(recipient.trim());
  const nativeTicker = getTickerByNetwork(network);
  const cost = RgbWallet.estimateSendCost(network, recipient.trim());
  const gapAsset = gaps ? (gaps.assets.length ? gaps.assets.find((t) => t.id === assetId) : undefined) : undefined;
  const changeRecipient = (value: string) => {
    setRecipient(value);
    // A different request has different gaps; a typed amount belonged to the old one.
    if (gaps) {
      setGaps(null);
      setAmountStr('');
    }
  };

  return (
    <div>
      <h2>Send {isInvoiceMode ? 'RGB asset' : 'tBTC'}</h2>

      {step !== Step.Prepared ? (
        <>
          <div style={{ textAlign: 'left' }}>
            <b>Recipient address or invoice</b>
            <div style={{ marginBottom: 10 }}></div>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <Input data-testid="SendRgb.Recipient" type="text" placeholder="rgb:… or tb1p…" value={recipient} onChange={(e) => changeRecipient(e.target.value)} />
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
                onClick={async () => {
                  const scanned = await scanQr();
                  if (scanned) changeRecipient(scanned);
                }}
              >
                <Scan />
              </Button>
            </div>
          </div>

          {isInvoiceMode && gaps?.assets.length ? (
            <div style={{ textAlign: 'left' }}>
              <b>Asset to send</b>
              <div style={{ marginBottom: 10 }}></div>
              <Select value={assetId} onChange={(e) => setAssetId(e.target.value)} data-testid="SendRgb.Asset">
                {gaps.assets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.symbol || t.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          {isInvoiceMode && gaps?.amount ? (
            <div style={{ textAlign: 'left' }}>
              <b>Amount{gapAsset ? ` (${gapAsset.symbol || gapAsset.name})` : ''}</b>
              <div style={{ marginBottom: 10 }}></div>
              <Input type="text" inputMode="decimal" placeholder="0.00" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} data-testid="SendRgb.InvoiceAmount" />
            </div>
          ) : null}

          {!isInvoiceMode && recipient.trim().length > 0 ? (
            <div style={{ textAlign: 'left' }}>
              <b>Amount (tBTC)</b>
              <div style={{ marginBottom: 10 }}></div>
              <Input type="text" inputMode="decimal" placeholder="0.0001" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} data-testid="SendRgb.Amount" />
              {vanillaSatBalance !== null ? <div style={{ color: 'gray', marginBottom: 15 }}>Available: {formatBalance(String(vanillaSatBalance), 8, 8)} tBTC</div> : null}
            </div>
          ) : null}
        </>
      ) : null}

      {error ? (
        <div style={{ color: 'red', width: '100%', marginBottom: 15 }}>
          <span style={{ fontSize: 16 }}>{error}</span>
        </div>
      ) : null}

      {step === Step.Loading ? <span>Preparing…</span> : null}
      {step === Step.Sending ? <span>Sending…</span> : null}

      {step === Step.Init ? (
        <WideButton onClick={prepare} data-testid="SendRgb.Continue" disabled={!recipient.trim()}>
          <SendIcon /> Continue
        </WideButton>
      ) : null}

      {step === Step.Prepared && decoded.current ? (
        <div>
          <div
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid rgba(255,255,255,0.18)',
              borderRadius: 8,
              padding: 12,
              margin: '10px 0',
              color: 'white',
              fontSize: 14,
            }}
          >
            {decoded.current.isInvoice ? (
              <div>
                <div style={{ marginBottom: 4 }}>
                  <b>Asset:</b> {decoded.current.token.symbol || decoded.current.token.name}
                </div>
                <div style={{ marginBottom: 4 }}>
                  <b>Amount:</b> {formatBalance(decoded.current.amountBase.toString(), decoded.current.token.decimals, 8)} {decoded.current.token.symbol}
                </div>
                <div style={{ wordBreak: 'break-all', fontSize: 11, color: '#ccc' }}>
                  <b>To:</b> {recipient.trim()}
                </div>
              </div>
            ) : (
              <div>
                <div style={{ marginBottom: 4 }}>
                  <b>Amount:</b> {amountStr} tBTC ({decoded.current.amountSats} sats)
                </div>
                <div style={{ wordBreak: 'break-all', fontSize: 11, color: '#ccc' }}>
                  <b>To:</b> {recipient.trim()}
                </div>
              </div>
            )}
            <div style={{ marginTop: 8 }} data-testid="SendRgb.Fee">
              <b>Network fee:</b> ≈ {formatBalance(String(cost.totalSats), 8, 8)} {nativeTicker}
            </div>
          </div>

          <HodlButton onHold={broadcast} data-testid="SendRgb.Confirm">
            <SendIcon /> Hold to confirm send
          </HodlButton>

          <button
            onClick={() => {
              setStep(Step.Init);
              setError('');
            }}
            style={{
              background: 'none',
              border: 'none',
              color: 'gray',
              textDecoration: 'underline',
              cursor: 'pointer',
              fontSize: 16,
              marginTop: 10,
            }}
          >
            Cancel
          </button>
        </div>
      ) : null}
    </div>
  );
};

export default SendRgb;
