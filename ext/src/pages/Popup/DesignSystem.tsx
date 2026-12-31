import React, { useRef, useState } from 'react';

import { DetachedSheet } from '../../components/DetachedSheet';

export { AddressBubble } from '../../components/home/AddressBubble';

const cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(' ');

export const SelectFeeSlider: React.FC<
  {
    onChange: (value: number) => void;
  } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange'>
> = ({ onChange, className, style, ...props }) => {
  const min = Number(props.min ?? 1);
  const max = Number(props.max ?? 5);
  // How far along the track the thumb is, for the filled part of the track.
  const progress = (value: number) => String((value - min) / (max - min));

  return (
    <input
      type="range"
      {...props}
      className={cx('lz-range', className)}
      style={{ ...style, '--lz-range-progress': progress(Number(props.value ?? props.defaultValue ?? min)) } as React.CSSProperties}
      min={min}
      max={max}
      onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
        event.target.style.setProperty('--lz-range-progress', progress(+event.target.value));
        onChange(+event.target.value);
      }}
    />
  );
};

export const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { disabled?: boolean }> = ({ children, className, ...props }) => (
  <button type="button" {...props} className={cx('lz-btn', className)}>
    {children}
  </button>
);

/** The main button of a screen: as wide as its container. */
export const WideButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { disabled?: boolean }> = ({ children, className, ...props }) => (
  <button type="button" {...props} className={cx('lz-btn', 'lz-btn--wide', className)}>
    {children}
  </button>
);

export const HodlButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { disabled?: boolean; holdTime?: number; onHold?: () => void }> = ({
  children,
  disabled,
  holdTime = 2000, // default hold time is 2000 milliseconds (2 seconds)
  onHold,
  className,
  ...props
}) => {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const startProgress = () => {
    if (disabled) return;
    setHolding(true);
    setProgress(0);
    timeoutRef.current = setInterval(() => {
      setProgress((prevProgress) => {
        if (prevProgress < 100) {
          return prevProgress + (100 * 10) / holdTime; // increment based on holdTime
        }
        clearInterval(timeoutRef.current!);
        return 100;
      });
    }, 10);
  };

  const stopProgress = () => {
    if (progress >= 100) {
      onHold && onHold();
    }
    clearInterval(timeoutRef.current!);
    setProgress(0);
    setHolding(false);
  };

  return (
    <button
      type="button"
      {...props}
      className={cx('lz-btn', 'lz-btn--wide', className)}
      disabled={disabled}
      onMouseDown={startProgress}
      onMouseUp={stopProgress}
      onMouseLeave={stopProgress}
      onTouchStart={startProgress}
      onTouchEnd={stopProgress}
    >
      {holding ? <span className="lz-btn-progress" style={{ width: `${Math.min(progress, 100)}%` }} /> : null}
      {children}
    </button>
  );
};

export const Input: React.FC<React.InputHTMLAttributes<HTMLInputElement>> = ({ className, ...props }) => <input {...props} className={cx('lz-input', className)} />;

export const RadioButton: React.FC<React.InputHTMLAttributes<HTMLInputElement> & { label: string }> = ({ label, ...props }) => (
  <label className="lz-check">
    <input type="radio" {...props} />
    <span>{label}</span>
  </label>
);

export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({ className, ...props }) => <select {...props} className={cx('lz-select', className)} />;

/** A sheet over the screen. `closable={false}` leaves no way out but the buttons inside. */
export const Modal: React.FC<{
  children: React.ReactNode;
  onClose?: () => void;
  closable?: boolean;
}> = ({ children, onClose, closable = true }) => (
  <DetachedSheet variant="base" onClose={() => (closable ? onClose?.() : undefined)}>
    <div className="lz-sheet-body">{children}</div>
  </DetachedSheet>
);
