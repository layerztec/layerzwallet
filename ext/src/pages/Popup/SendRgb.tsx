import assert from 'assert';
import BigNumber from 'bignumber.js';
import { Scan, SendIcon } from 'lucide-react';
import React, { useContext, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { rgbErrorText, RgbWallet, sentButNotBackedUp } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbFeeRate } from '@shared/hooks/useRgbFeeRate';
import { RGB_SEND_STATE_TEXT, rgbSentNotBackedUpText, useRgbSendState } from '@shared/hooks/useRgbSendState';
import { getTickerByNetwork } from '@shared/models/network-getters';
import { isRgbRequest, planRgbSend, RGB_ASSET_NEEDS_REQUEST, rgbFeeChoices } from '@shared/modules/rgb-screens';
import { formatBalance, formatExactAmount } from '@shared/modules/string-utils';
import { isRgbNetwork, NETWORK_RGB } from '@shared/types/networks';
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
  assets: CachedTokenInfo[]; // the ones to pick from; empty when the asset is settled
  asset?: CachedTokenInfo; // the settled one
};

type DecodedTaprootState = {
  isInvoice: false;
  amountSats: number;
};

// The names the Bitcoin send screen of the extension gives the three rates.
const FEE_NAMES = { slow: 'Economy', medium: 'Standard', fast: 'Priority' };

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
  const [notBackedUp, setNotBackedUp] = useState<{ paused: boolean } | null>(null);
  const [vanillaSatBalance, setVanillaSatBalance] = useState<number | null>(null);
  // The fee of the bitcoin send on the confirm screen, as the wallet tells it for this amount.
  const [btcFeeSats, setBtcFeeSats] = useState<number | null>(null);
  const [gaps, setGaps] = useState<InvoiceGaps | null>(null);
  const [assetId, setAssetId] = useState<string>('');
  const decoded = useRef<DecodedInvoiceState | DecodedTaprootState | null>(null);
  const walletRef = useRef<RgbWallet | null>(null);
  const sendState = useRgbSendState(() => walletRef.current, sentAssetId, txid);
  const { rates, feeRate, setFeeRate } = useRgbFeeRate(network, accountNumber, BackgroundCaller);
  // Set while the user types a rate of their own: the text as typed, so that it can be empty on the way.
  const [customFeeRate, setCustomFeeRate] = useState<string | null>(null);

  if (!isRgbNetwork(network)) {
    return (
      <div>
        <h2>Send</h2>
        <p style={{ color: '#ff8a8a' }}>Switch to an RGB network to send RGB assets.</p>
      </div>
    );
  }

  const nativeTicker = getTickerByNetwork(network);

  const prepare = async () => {
    setError('');
    setStep(Step.Loading);
    try {
      const trimmed = recipient.trim();
      assert(trimmed, 'Recipient is required');
      assert(RgbWallet.isAddressValid(trimmed, network), 'Invalid address or invoice');
      assert(Number.isInteger(feeRate) && feeRate >= 1, 'Enter a fee rate in whole sat/vB, 1 or more');
      // The rate of Continue is the rate paid: an estimate that comes later does not move it.
      setFeeRate(feeRate);

      const wallet = await BackgroundCaller.lazyInitWallet(network, accountNumber);
      assert(wallet instanceof RgbWallet, 'Wallet is not an RgbWallet');
      walletRef.current = wallet;

      if (isRgbRequest(trimmed)) {
        const d = await wallet.decodeInvoice(trimmed);
        assert(d, 'Could not decode invoice');
        await wallet.fetchTokenBalances();
        const tokens = wallet.getTokenBalances();

        // A request may leave the asset, the amount or both to the sender (our own Receive screen makes such requests by
        // default). Ask for what is missing, then come back here on the next Continue.
        let plan = planRgbSend(d, tokens, presetAssetId);
        const choices = plan.kind === 'pick' ? plan.tokens : [];
        // The picker is on screen and holds the user's choice: plan with it.
        if (gaps?.assets.length && choices.some((t) => t.id === assetId)) plan = planRgbSend(d, tokens, assetId);
        if (plan.kind === 'refused') throw new Error(plan.reason);
        if (plan.kind === 'pick' || (plan.amountBase === undefined && !amountStr.trim())) {
          setGaps({ amount: plan.amountBase === undefined, assets: choices, asset: plan.kind === 'send' ? plan.token : undefined });
          if (plan.kind === 'pick') setAssetId(choices[0].id);
          setStep(Step.Init);
          return;
        }

        const { token } = plan;
        let amountBase = plan.amountBase;
        if (amountBase === undefined) {
          const typed = new BigNumber(amountStr.trim().replace(',', '.')).shiftedBy(token.decimals);
          assert(typed.isFinite() && typed.gt(0), 'Enter an amount above zero');
          assert(typed.isInteger(), token.decimals ? `This asset has at most ${token.decimals} decimal places` : 'This asset has no decimal places');
          amountBase = BigInt(typed.toFixed(0));
          assert(new BigNumber(token.balance ?? '0').gte(amountBase.toString()), `Not enough ${token.symbol || token.name}`);
        }

        decoded.current = { isInvoice: true, token, amountBase };
      } else {
        // The screen was opened to send one asset: a bitcoin address cannot receive it.
        assert(!presetAssetId, RGB_ASSET_NEEDS_REQUEST);
        // A bitcoin send: the amount comes from the user.
        const n = Number(amountStr);
        assert(!isNaN(n) && n > 0, 'Amount must be a positive number');
        const sats = new BigNumber(amountStr).multipliedBy(new BigNumber(10).pow(8)).toNumber();
        assert(Number.isInteger(sats) && sats > 0, 'Amount must be a positive integer in sats');

        // What one send can carry: the balance less the fee. Above it the engine refuses, with "insufficient funds", after the confirm.
        const max = await wallet.maxBtcSendSats(feeRate);
        setVanillaSatBalance(max);
        assert(sats <= max, `Not enough ${nativeTicker}: ${formatBalance(String(max), 8, 8)} can be sent, the rest pays the network fee`);
        setBtcFeeSats(await wallet.btcSendFeeSats(sats, feeRate));

        decoded.current = { isInvoice: false, amountSats: sats };
      }

      await askMnemonic();
      setStep(Step.Prepared);
    } catch (e: any) {
      setError(rgbErrorText(e, 'Failed to prepare transaction'));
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
        id = await wallet.transferToken(d.token.id, d.amountBase, recipient.trim(), undefined, feeRate);
      } else {
        id = await wallet.pay(recipient.trim(), d.amountSats, feeRate);
      }
      assert(id, 'Transaction failed');
      setTxid(id);
      setSentAssetId(d.isInvoice ? d.token.id : '');
      setStep(Step.Sent);
    } catch (e: any) {
      // An error with a txid: the send is on the network, or (an asset) handed to the receiver; only its backup failed.
      // Returning to Prepared here would re-enable Confirm and a second hold would pay a second time.
      const sent = sentButNotBackedUp(e);
      if (sent) {
        setTxid(sent.txid);
        setSentAssetId(decoded.current?.isInvoice ? decoded.current.token.id : '');
        setNotBackedUp(sent);
        setStep(Step.Sent);
        return;
      }
      setError(rgbErrorText(e, 'Send failed'));
      setStep(Step.Prepared);
    }
  };

  if (step === Step.Sent) {
    const sent = notBackedUp ? rgbSentNotBackedUpText(notBackedUp, sentAssetId ? sendState : undefined) : RGB_SEND_STATE_TEXT[sendState];
    const color = sendState === 'failed' ? '#FF6B6B' : sendState === 'waiting_receiver' ? '#E0A800' : '#4CAF50';
    return (
      <div style={{ textAlign: 'center', padding: '20px' }} data-testid={`rgb-send-state-${sendState}`}>
        <div style={{ color, fontSize: 48, marginBottom: 20 }}>{sendState === 'failed' ? '✕' : sendState === 'waiting_receiver' ? '…' : '✓'}</div>
        <h2 style={{ color, marginBottom: 15 }}>{sent.title}</h2>
        <p style={{ color: '#ccc', marginBottom: 6 }}>{sent.text}</p>
        {notBackedUp && !notBackedUp.paused ? <p style={{ color: '#ffb86b', fontSize: 12, marginBottom: 6 }}>Retry the backup from the notice on the wallet home.</p> : null}
        {txid ? <p style={{ color: '#888', fontSize: 12, wordBreak: 'break-all', marginBottom: 18 }}>txid: {txid}</p> : null}
        <WideButton onClick={() => navigate('/')}>Back to Wallet</WideButton>
      </div>
    );
  }

  const isInvoiceMode = isRgbRequest(recipient);
  const cost = RgbWallet.estimateSendCost(network, recipient.trim(), feeRate);
  const feeChoices = rates ? rgbFeeChoices(rates) : [];
  const gapAsset = gaps?.assets.length ? gaps.assets.find((t) => t.id === assetId) : gaps?.asset;
  const changeRecipient = (value: string) => {
    // An amount typed for a bitcoin address is bitcoin, one typed for a request is the asset: it does not go from one kind of recipient to the other.
    if (isRgbRequest(value) !== isRgbRequest(recipient)) setAmountStr('');
    setRecipient(value);
    // A different request has different gaps; a typed amount belonged to the old one.
    if (gaps) {
      setGaps(null);
      setAmountStr('');
    }
  };

  return (
    <div>
      <h2>Send {isInvoiceMode || presetAssetId ? 'RGB asset' : nativeTicker}</h2>

      {step !== Step.Prepared ? (
        // What is being checked or sent is what was entered: nothing can be edited meanwhile.
        <fieldset disabled={step !== Step.Init} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
          <div style={{ textAlign: 'left' }}>
            <b>Recipient address or invoice</b>
            <div style={{ marginBottom: 10 }}></div>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <Input
                data-testid="SendRgb.Recipient"
                type="text"
                placeholder={presetAssetId ? 'rgb:…' : `rgb:… or ${network === NETWORK_RGB ? 'bc1' : 'tb1'}…`}
                value={recipient}
                onChange={(e) => changeRecipient(e.target.value)}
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
              <b>Amount ({nativeTicker})</b>
              <div style={{ marginBottom: 10 }}></div>
              <Input type="text" inputMode="decimal" placeholder="0.0001" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} data-testid="SendRgb.Amount" />
              {vanillaSatBalance !== null ? (
                <div style={{ color: 'gray', marginBottom: 15 }}>
                  Available: {formatBalance(String(vanillaSatBalance), 8, 8)} {nativeTicker}
                </div>
              ) : null}
            </div>
          ) : null}

          {recipient.trim() ? (
            <div style={{ textAlign: 'left', marginBottom: 15 }}>
              <b>Network fee</b>
              <div style={{ marginBottom: 10 }}></div>
              <Select
                data-testid="SendRgb.FeeRate"
                value={customFeeRate === null ? String(feeRate) : 'custom'}
                onChange={(e) => {
                  setCustomFeeRate(e.target.value === 'custom' ? String(feeRate) : null);
                  setFeeRate(e.target.value === 'custom' ? feeRate : Number(e.target.value));
                }}
              >
                {feeChoices.map(({ speed, rate }) => (
                  <option key={speed} value={rate}>
                    {FEE_NAMES[speed]} ({rate} sat/vB)
                  </option>
                ))}
                {customFeeRate === null && !feeChoices.some(({ rate }) => rate === feeRate) ? <option value={feeRate}>{feeRate} sat/vB</option> : null}
                <option value="custom">Custom</option>
              </Select>
              {customFeeRate !== null ? (
                <Input
                  data-testid="SendRgb.CustomFeeRate"
                  type="number"
                  min={1}
                  step={1}
                  placeholder="sat/vB"
                  value={customFeeRate}
                  onChange={(e) => {
                    setCustomFeeRate(e.target.value);
                    setFeeRate(Number(e.target.value));
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </fieldset>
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
                  <b>Amount:</b> {formatExactAmount(decoded.current.amountBase, decoded.current.token.decimals)} {decoded.current.token.symbol}
                </div>
                <div style={{ wordBreak: 'break-all', fontSize: 11, color: '#ccc' }}>
                  <b>To:</b> {recipient.trim()}
                </div>
              </div>
            ) : (
              <div>
                <div style={{ marginBottom: 4 }}>
                  <b>Amount:</b> {amountStr} {nativeTicker} ({decoded.current.amountSats} sats)
                </div>
                <div style={{ wordBreak: 'break-all', fontSize: 11, color: '#ccc' }}>
                  <b>To:</b> {recipient.trim()}
                </div>
              </div>
            )}
            <div style={{ marginTop: 8 }} data-testid="SendRgb.Fee">
              <b>Network fee:</b> ≈ {formatBalance(String(isInvoiceMode || btcFeeSats === null ? cost.totalSats : btcFeeSats), 8, 8)} {nativeTicker} ({feeRate} sat/vB)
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
