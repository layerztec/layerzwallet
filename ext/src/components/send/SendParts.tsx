import { AlertCircle, Check, Loader, Loader2, Scan, X } from 'lucide-react';
import React, { useState } from 'react';

import { Select } from '../../pages/Popup/DesignSystem';
import { Screen } from '../Screen';

import '../../pages/Popup/Send.css';

/** A send screen: its body is a column of the blocks below, its footer holds the error and the main button. */
export const SendScreen: React.FC<Omit<React.ComponentProps<typeof Screen>, 'bodyClassName'>> = (props) => <Screen {...props} bodyClassName="send-body" />;

/** Lines under the header that say what is being sent. */
export const SendLead: React.FC<{ title?: string; note?: string }> = ({ title, note }) => (
  <div className="send-lead">
    {title ? <h2 className="send-lead-title">{title}</h2> : null}
    {note ? <span className="send-lead-note">{note}</span> : null}
  </div>
);

/** A one-line input in its well: the label above the text, a scan button on the right when `onScan` is given. */
export const SendField: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { label?: string; onScan?: () => void }> = ({ label, onScan, ...input }) => (
  <div className="send-well">
    <label className="send-well-main">
      {label ? (
        <span className="send-well-label" title={label}>
          {label}
        </span>
      ) : null}
      <input {...input} className="send-well-input" />
    </label>
    {onScan ? (
      <button type="button" className="send-scan" aria-label="Scan QR code" onClick={onScan}>
        <Scan size={20} />
      </button>
    ) : null}
  </div>
);

/** A native select in the same well. */
export const SendSelect: React.FC<React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }> = ({ label, children, ...select }) => (
  <div className="send-well">
    <label className="send-well-main">
      <span className="send-well-label">{label}</span>
      <Select {...select} className="send-well-select">
        {children}
      </Select>
    </label>
  </div>
);

/** The amount block: a big number with its ticker, and under it a line such as the balance. The number shrinks to stay whole as it grows. */
export const SendAmount: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { label?: string; ticker?: string; hint?: React.ReactNode }> = ({ label, ticker, hint, onChange, ...input }) => {
  const wordy = (input.placeholder?.length ?? 0) > 8;
  const [typed, setTyped] = useState('');
  const chars = String(input.value ?? typed).length;

  return (
    <div className="send-amount">
      <label className="send-amount-main">
        {label ? <span className="send-amount-label">{label}</span> : null}
        <span className="send-amount-row">
          <span className="send-amount-field" style={{ '--send-amount-chars': Math.max(chars, 1) } as React.CSSProperties}>
            <input
              {...input}
              className={wordy ? 'send-amount-input send-amount-input--wordy' : 'send-amount-input'}
              onChange={(event) => {
                setTyped(event.target.value);
                onChange?.(event);
              }}
            />
          </span>
          {ticker ? <span className="send-amount-ticker">{ticker}</span> : null}
        </span>
      </label>
      {hint ? <div className="send-amount-hint">{hint}</div> : null}
    </div>
  );
};

/** The fee block: what the fee is, with the control that changes it next to it (`action`) or under it (children). */
export const SendFee: React.FC<{ label?: string; value: React.ReactNode; action?: React.ReactNode; children?: React.ReactNode }> = ({ label, value, action, children }) => (
  <div className="send-fee">
    <div className="send-fee-head">
      <div className="send-fee-main">
        {label ? <span className="send-fee-label">{label}</span> : null}
        <span className="send-fee-value">{value}</span>
      </div>
      {action}
    </div>
    {children}
  </div>
);

/** A card of the confirm view. */
export const SendSection: React.FC<{ title?: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="send-section">
    {title ? <h3 className="send-section-title">{title}</h3> : null}
    <div className="send-section-body">{children}</div>
  </section>
);

type SendRowProps = React.HTMLAttributes<HTMLDivElement> & {
  label: string;
  /** Machine text: monospace, breaks anywhere. */
  mono?: boolean;
  /** One line, cut with an ellipsis. */
  clip?: boolean;
  /** Words or an address, not a figure: under the label it reads from the left. */
  text?: boolean;
  /** A control after the value. */
  action?: React.ReactNode;
};

/** A label and its value inside a `SendSection`. The value stays beside the label while it fits there, else goes under it. */
export const SendRow: React.FC<SendRowProps> = ({ label, mono, clip, text, action, children, ...rest }) => (
  <div {...rest} className={text ? 'send-row send-row--text' : 'send-row'}>
    <span className="send-row-label">{label}</span>
    <span className={['send-row-value', mono ? 'send-row-value--mono' : '', clip ? 'send-row-value--clip' : ''].filter(Boolean).join(' ')}>{children}</span>
    {action}
  </div>
);

/** A recipient in full inside a `SendSection`, its first and last six characters lit. An invoice of a thousand characters scrolls. */
export const SendAddress: React.FC<{ value: string }> = ({ value }) => (
  <div className="send-address">
    {value.length > 16 ? (
      <>
        <span className="send-address-edge">{value.slice(0, 6)}</span>
        {value.slice(6, -6)}
        <span className="send-address-edge">{value.slice(-6)}</span>
      </>
    ) : (
      value
    )}
  </div>
);

export const SendError: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="send-error" role="alert">
    <AlertCircle size={16} aria-hidden />
    <span className="send-error-text">{children}</span>
  </div>
);

/** An error that is the content of the body, not a remark above the main button. */
export const SendAlert: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="lz-alert send-alert" role="alert">
    {children}
  </div>
);

/** A spinner with a word: in the footer it stands where the main button would be, in the body it fills the screen. */
export const SendProgress: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="lz-loading send-progress" role="status">
    <Loader2 className="animate-spin" size={24} aria-hidden />
    <span>{children}</span>
  </div>
);

/** The confirm step's buttons in the footer: one under the other, side by side in a short window. */
export const SendActions: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="send-actions">{children}</div>;

const RESULT_ICONS = { success: Check, pending: Loader, error: X };
const RESULT_ICON_CLASSES = { success: 'lz-result-icon', pending: 'lz-result-icon lz-result-icon--pending', error: 'lz-result-icon lz-result-icon--failed' };

type SendResultProps = React.HTMLAttributes<HTMLDivElement> & {
  tone: keyof typeof RESULT_ICONS;
  title: string;
  /** As tall as its content, for a result that has cards under it. */
  compact?: boolean;
};

/** How the send ended: the kit's result block (a badge, a title), and what the children add. */
export const SendResult: React.FC<SendResultProps> = ({ tone, title, compact, children, ...rest }) => {
  const Icon = RESULT_ICONS[tone];

  return (
    <div {...rest} className={compact ? 'lz-result send-result send-result--compact' : 'lz-result send-result'}>
      <div className={RESULT_ICON_CLASSES[tone]} aria-hidden>
        <Icon size={28} />
      </div>
      <h2 className="lz-result-title">{title}</h2>
      {children}
    </div>
  );
};
