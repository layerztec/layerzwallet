import React from 'react';

import './WalletToolButton.css';

/** A small secondary button, such as Copy next to an address. */
export const WalletToolButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className, children, ...props }) => (
  <button type="button" className={['wallet-tool-button', className].filter(Boolean).join(' ')} {...props}>
    {children}
  </button>
);
