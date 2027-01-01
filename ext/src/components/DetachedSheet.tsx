import React, { useEffect } from 'react';

import { getNetworkPrimaryColor } from '@shared/constants/Colors';

import './DetachedSheet.css';

type DetachedSheetProps = {
  children: React.ReactNode;
  variant: string;
  onClose: () => void;
};

/** A sheet that rises from the bottom edge, tinted with the colour of a network. */
export const DetachedSheet: React.FC<DetachedSheetProps> = ({ children, variant, onClose }) => {
  const primaryColor = getNetworkPrimaryColor(variant);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="detached-sheet-overlay" role="presentation" onClick={onClose}>
      <div className="detached-sheet-panel" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="detached-sheet-bg" aria-hidden>
          <div
            className="detached-sheet-gradient"
            style={{
              backgroundImage: `radial-gradient(163% 75% at 49% -24%, ${primaryColor} 0%, #000000 70%)`,
            }}
          />
          <div className="detached-sheet-blur" />
        </div>
        <div className="detached-sheet-handle-wrap" aria-hidden>
          <div className="detached-sheet-handle" />
        </div>
        <div className="detached-sheet-content">{children}</div>
      </div>
    </div>
  );
};
