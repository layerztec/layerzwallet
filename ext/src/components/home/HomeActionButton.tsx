import React from 'react';
import { LucideIcon } from 'lucide-react';

type HomeActionButtonProps = {
  title: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
};

/** A round action under the balance: the icon on a glass surface, the name below. */
export const HomeActionButton: React.FC<HomeActionButtonProps> = ({ title, icon: Icon, onClick, disabled, testId }) => (
  <button type="button" className="home-action-button" onClick={onClick} disabled={disabled} data-testid={testId}>
    <span className="home-action-button-surface">
      <Icon size={24} color="rgba(255, 255, 255, 0.8)" strokeWidth={2} aria-hidden />
    </span>
    <span className="home-action-button-label">{title}</span>
  </button>
);
