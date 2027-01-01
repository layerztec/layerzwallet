import { Settings } from 'lucide-react';
import React, { useContext, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { RadialGradientScreen } from '../../components/home/RadialGradientScreen';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { BackgroundCaller } from '../../modules/background-caller';
import { WideButton } from './DesignSystem';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { NETWORK_BITCOIN } from '@shared/types/networks';

import './UnlockPassword.css';

export default function UnlockPassword() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { setStep } = useContext(InitializationContext);
  const { askMnemonic } = useContext(AskMnemonicContext);

  const triggerUnlock = async () => {
    const mnemonic = await askMnemonic();
    if (mnemonic) {
      console.log('have mnemonic, unlocked');
      await BackgroundCaller.setMasterSeed(mnemonic);
      setStep(EStep.READY);
      if (pathname !== '/action') navigate('/');
    }
  };

  useEffect(() => {
    triggerUnlock();
    // need to trigger it only once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <RadialGradientScreen network={NETWORK_BITCOIN}>
      <header className="unlock-header">
        <button type="button" className="lz-header-action" aria-label="Settings" data-testid="settings-button" onClick={() => navigate('/settings')}>
          <Settings size={20} />
        </button>
      </header>
      <div className="unlock-scroll lz-scroll">
        <main className="unlock-content">
          <h1 className="lz-title">Unlock your wallet</h1>
          <p className="unlock-subtitle">Enter password to unlock your wallet</p>
          <WideButton onClick={triggerUnlock}>Unlock wallet</WideButton>
        </main>
      </div>
    </RadialGradientScreen>
  );
}
