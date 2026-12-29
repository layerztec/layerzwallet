import React, { useContext, useState } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useSettings } from '@shared/hooks/useSettings';
import { networkAfterSetting } from '@shared/models/network-getters';
import { RadialGradientScreen } from '../components/home/RadialGradientScreen';
import { ThemedText } from '../components/ThemedText';
import { showDesktopNotification } from '../modules/notifications';
import { resetAppState } from '../modules/reset-app-state';
import { rgbEngineInUse } from '../modules/rgb-adapter';
import { runSelfDiagnostics, type DiagnosticResult } from '../modules/self-diagnostics';
import { WalletToolButton } from '../components/home/WalletToolButton';
import './Home.css';
import './SettingsPage.css';

const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { network, setNetwork } = useContext(NetworkContext);
  const { setStep } = useContext(InitializationContext);
  const { setAccountNumber } = useContext(AccountNumberContext);
  const { settings, updateSetting } = useSettings();
  const [isResetting, setIsResetting] = useState(false);
  const [isDiagnosing, setIsDiagnosing] = useState(false);
  const [results, setResults] = useState<DiagnosticResult[] | null>(null);

  const allPassed = results !== null && results.every((r) => r.ok);
  const overallStatus = results === null ? null : allPassed ? 'OK' : 'FAILED';

  const handleRunDiagnostics = async () => {
    setIsDiagnosing(true);
    setResults(null);
    try {
      setResults(await runSelfDiagnostics());
    } catch (err) {
      console.error('Self-diagnostics crashed:', err);
      setResults([{ name: 'Self-diagnostics runner', ok: false, detail: err instanceof Error ? err.message : String(err) }]);
    } finally {
      setIsDiagnosing(false);
    }
  };

  const handleTestNotification = async () => {
    await showDesktopNotification({
      title: 'Layerz Wallet',
      subtitle: 'Test notification',
      body: 'If you can see this, native OS notifications are working.',
    });
  };

  const showTestnets = settings.showTestnets === 'ON';

  const handleToggleTestnets = async () => {
    const value = showTestnets ? 'OFF' : 'ON';
    await updateSetting('showTestnets', value);
    // A test network cannot stay selected once test networks are hidden.
    const next = networkAfterSetting('showTestnets', value, network);
    if (next) setNetwork(next);
  };

  const handleClearStorage = async () => {
    if (
      !window.confirm(
        'Clear all wallet data and return to onboarding?\n\nThis removes your mnemonic, settings, and cached balances from this device. This cannot be undone. RGB assets also need their cloud backup to come back.'
      )
    ) {
      return;
    }

    setIsResetting(true);
    let cleared = true;
    try {
      await resetAppState();
    } catch (err) {
      cleared = false;
      console.error('Failed to reset app state:', err);
      alert('Failed to clear storage. See console for details.');
    }
    // With RGB opened in this page, only a new document lets go of its data and of the wallet in memory. Asked after
    // the reset: an open that was under way when it began counts, and none can begin once the wallets are closed.
    if (rgbEngineInUse()) {
      try {
        // Without the hash: a reload of an address with one gets no answer over views://.
        window.history.replaceState(null, '', window.location.pathname);
      } catch {
        // Reload anyway.
      }
      window.location.reload();
      return;
    }
    if (cleared) {
      // The settings went with the storage: their copy in memory must not keep test networks on.
      if (showTestnets) await handleToggleTestnets();
      setAccountNumber(-1);
      navigate('/');
      setStep(EStep.INTRO);
    }
    setIsResetting(false);
  };

  return (
    <RadialGradientScreen network={network} className="home-screen">
      <div className="home-subpage-shell">
        <ThemedText type="headline" style={{ color: '#fff', marginBottom: 16 }}>
          Settings
        </ThemedText>

        <div className="wallet-tool-button-group">
          <WalletToolButton block onClick={() => navigate('/home')} data-testid="settings-back-button">
            Back
          </WalletToolButton>
          <WalletToolButton block onClick={handleRunDiagnostics} disabled={isDiagnosing} data-testid="run-diagnostics-button">
            {isDiagnosing ? 'Running self-test…' : 'Run self-test'}
          </WalletToolButton>
          <WalletToolButton block onClick={handleTestNotification} data-testid="test-notification-button">
            Send test notification
          </WalletToolButton>
          <WalletToolButton block onClick={handleToggleTestnets} data-testid="toggle-testnets-button">
            {showTestnets ? 'Hide test networks' : 'Show test networks'}
          </WalletToolButton>
          <WalletToolButton block onClick={handleClearStorage} disabled={isResetting} data-testid="clear-storage-button">
            {isResetting ? 'Clearing…' : 'Clear storage'}
          </WalletToolButton>
        </div>

        {(isDiagnosing || results !== null) && (
          <div className="diagnostics" data-testid="messages">
            {overallStatus !== null && (
              <div className={`diagnostics-status diagnostics-status--${allPassed ? 'ok' : 'fail'}`} data-testid="diagnostics-status">
                {allPassed ? '✓ All checks passed — OK' : '✗ Some checks failed — FAILED'}
              </div>
            )}
            {results === null && isDiagnosing && <div className="diagnostics-row diagnostics-row--pending">Running…</div>}
            {results?.map((result, index) => (
              <div key={result.name} className={`diagnostics-row diagnostics-row--${result.ok ? 'ok' : 'fail'}`} data-testid={`diagnostic-row-${index}`}>
                <span className="diagnostics-row-icon">{result.ok ? '✓' : '✗'}</span>
                <span className="diagnostics-row-name">{result.name}</span>
                <span className="diagnostics-row-detail">{result.detail}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </RadialGradientScreen>
  );
};

export default SettingsPage;
