import { X } from 'lucide-react';
import React from 'react';

import { DetachedSheet } from './DetachedSheet';

import './ActionSheet.css';

export type ActionSheetAction = { label: React.ReactNode; onClick: () => void; testId?: string; disabled?: boolean };

/** A list of choices in a sheet at the bottom of the window. Picking one closes it. */
export const ActionSheet: React.FC<{ title?: string; network?: string; actions: ActionSheetAction[]; onClose: () => void }> = ({ title, network = 'base', actions, onClose }) => (
  <DetachedSheet variant={network} onClose={onClose}>
    <div className="action-popup-header">
      <h2 className="action-popup-title">{title}</h2>
      <button type="button" className="action-popup-close" aria-label="Close" onClick={onClose}>
        <X size={16} />
      </button>
    </div>
    <div className="action-popup-actions">
      {actions.map((action, index) => (
        <button
          key={index}
          type="button"
          className="action-popup-item"
          disabled={action.disabled}
          data-testid={action.testId}
          onClick={() => {
            onClose();
            action.onClick();
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  </DetachedSheet>
);
