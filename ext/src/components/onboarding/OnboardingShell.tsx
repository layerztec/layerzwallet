import { ArrowRight, Settings } from 'lucide-react';
import React from 'react';
import { useNavigate } from 'react-router';

import './Onboarding.css';

type OnboardingShellProps = {
  children: React.ReactNode;
  footer?: React.ReactNode;
  bodyAlign?: 'center' | 'top';
  /** The gear that opens Settings. Off on a step whose content is lost by leaving it. */
  showSettings?: boolean;
};

export const OnboardingShell: React.FC<OnboardingShellProps> = ({ children, footer, bodyAlign = 'center', showSettings = true }) => {
  const navigate = useNavigate();

  return (
    <div className="onboarding-shell">
      <header className="onboarding-shell__header">
        {showSettings ? (
          <button type="button" className="lz-header-action" aria-label="Settings" data-testid="settings-button" onClick={() => navigate('/settings')}>
            <Settings size={20} />
          </button>
        ) : null}
      </header>
      <div className="onboarding-shell__stage">
        <div className="onboarding-shell__frame">
          <main className={`onboarding-shell__body lz-scroll${bodyAlign === 'top' ? ' onboarding-shell__body--top' : ''}`}>{children}</main>
          {footer ? <footer className="onboarding-shell__footer">{footer}</footer> : null}
        </div>
      </div>
    </div>
  );
};

type OnboardingButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className'>;

export const OnboardingPrimaryButton: React.FC<OnboardingButtonProps & { showArrow?: boolean }> = ({ children, showArrow, ...props }) => (
  <button type="button" {...props} className="onboarding-btn onboarding-btn--primary">
    {showArrow ? (
      <span className="onboarding-btn__icon-circle" aria-hidden>
        <ArrowRight size={13} strokeWidth={2.5} />
      </span>
    ) : null}
    {children}
  </button>
);

export const OnboardingSecondaryButton: React.FC<OnboardingButtonProps> = ({ children, ...props }) => (
  <button type="button" {...props} className="onboarding-btn onboarding-btn--secondary">
    {children}
  </button>
);
