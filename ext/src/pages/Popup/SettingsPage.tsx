import React, { useContext, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { BackgroundCaller } from '../../modules/background-caller';
import * as BlueElectrum from '@shared/blue_modules/BlueElectrum';
import { HDSegwitBech32Wallet } from '@shared/class/wallets/hd-segwit-bech32-wallet';
import { rgbBackupImportErrorText, RgbWallet } from '@shared/class/wallets/rgb-wallet';
import { SparkWallet } from '@shared/class/wallets/spark-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { SETTINGS_CONFIG } from '@shared/hooks/SettingsContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useSettings } from '@shared/hooks/useSettings';
import { clearWalletCache } from '@shared/modules/wallet-utils';
import { networkAfterSetting } from '@shared/models/network-getters';
import { isRgbNetwork, NETWORK_RGB } from '@shared/types/networks';
import { Csprng } from '../../class/rng';
import { Screen } from '../../components/Screen';
import { decrypt, encrypt } from '../../modules/encryption';
import { exportRgbBackup, importRgbBackup, wipeAllRgbData } from '../../modules/rgb-adapter';
import { closeOtherWalletPages } from '../../modules/wallet-pages';
import { LayerzStorage } from '../../class/layerz-storage';
import { Button, Select } from './DesignSystem';

import './SettingsPage.css';

const pck = require('../../../package.json');
// showRgbTools is for mobile: there are no such screens here.
const SETTING_KEYS = Object.keys(SETTINGS_CONFIG).filter((key) => key !== 'showRgbTools');

const SettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const { accountNumber, setAccountNumber } = useContext(AccountNumberContext);
  const { settings, updateSetting } = useSettings();
  const { network, setNetwork } = useContext(NetworkContext);
  const rgbFileInput = useRef<HTMLInputElement>(null);
  const [rgbBusy, setRgbBusy] = useState(false);

  const assert = (condition: boolean, message: string) => {
    if (!condition) throw new Error('Assertion failed: ' + message);
  };

  const log = async (text: string, tone?: 'ok' | 'fail') => {
    const messageDiv = document.createElement('div');
    messageDiv.className = tone ? `diagnostics-row diagnostics-row--${tone}` : 'diagnostics-row';
    messageDiv.textContent = text;
    document.getElementById('messages')?.appendChild(messageDiv);
    await new Promise((resolve) => setTimeout(resolve, 100)); // sleep to propagate
  };

  const setSelectedAccount = (value: string) => {
    console.log(typeof value, value);
    setAccountNumber(parseInt(value));
  };

  const handleSettingChange = async (key: string, value: string | boolean) => {
    try {
      await updateSetting(key as any, value);
      const next = networkAfterSetting(key, value, network);
      if (next) setNetwork(next);
    } catch (error) {
      console.error('Error updating setting:', error);
    }
  };

  // Backup acts on the selected RGB network; from any other network, on mainnet.
  const rgbBackupNetwork = isRgbNetwork(network) ? network : NETWORK_RGB;
  const rgbBackupTarget = async () => {
    const wallet = await BackgroundCaller.lazyInitWallet(rgbBackupNetwork, 0);
    if (!(wallet instanceof RgbWallet)) throw new Error('RGB wallet is unavailable');
    return { wallet, mnemonic: wallet.getSecret(), sdkNetwork: rgbBackupNetwork === NETWORK_RGB ? ('mainnet' as const) : ('testnet' as const) };
  };

  const handleExportRgbBackup = async () => {
    setRgbBusy(true);
    try {
      const { wallet, mnemonic, sdkNetwork } = await rgbBackupTarget();
      const bytes = await exportRgbBackup(wallet.sdk(), mnemonic, sdkNetwork);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `layerz-rgb-${sdkNetwork}.rgbbackup`;
      a.click();
      URL.revokeObjectURL(url);
      await log('RGB backup file saved. Export again after every receive or send.', 'ok');
    } catch (err: any) {
      await log('RGB backup export failed: ' + err.message, 'fail');
    } finally {
      setRgbBusy(false);
    }
  };

  const handleImportRgbBackup = async (file: File | undefined) => {
    if (!file) return;
    setRgbBusy(true);
    try {
      const { wallet, mnemonic, sdkNetwork } = await rgbBackupTarget();
      if (!window.confirm(`Replace the RGB ${sdkNetwork} wallet state on this browser with "${file.name}"? The file must come from this same seed.`)) {
        setRgbBusy(false);
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      // On the wallet's own turn: nothing of its is running on the engine being replaced.
      await wallet.runAndClose(() => importRgbBackup(wallet.sdk(), mnemonic, sdkNetwork, bytes));
      window.alert('RGB backup restored.');
    } catch (err: any) {
      window.alert('RGB backup import failed, previous state kept: ' + rgbBackupImportErrorText(err));
    }
    // The wallet's engine is disposed either way; start from a clean page.
    window.location.reload();
  };

  const runSelfTest = async () => {
    await log('starting...');
    try {
      const w = new SparkWallet();
      w.setSecret('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
      await w.init(LayerzStorage);
      assert(
        (await w.getOffchainReceiveAddress()) === 'spark1pgss9qfk8ygtphqqzkj2yhn43k3s7r3g8z822ffvpcm38ym094800574x5numh',
        'unexpected spark wallet getOffchainReceiveAddress(): ' + (await w.getOffchainReceiveAddress())
      );

      const data2encrypt = 'really long data string bla bla really long data string bla bla really long data string bla bla';
      const start = +new Date();
      const crypted = await encrypt(Csprng, data2encrypt, 'password', '53B63311-D2D5-4C62-9F7F-28F25447B825');
      const end = +new Date();
      console.log('encryption took', (end - start) / 1000, 'sec');
      const decrypted = await decrypt(crypted, 'password', '53B63311-D2D5-4C62-9F7F-28F25447B825');
      assert(decrypted === data2encrypt, 'decryption failed');

      if (!BlueElectrum.mainConnected) {
        await BlueElectrum.connectMain();
      }
      const balance = await BlueElectrum.getBalanceByAddress('3GCvDBAktgQQtsbN6x5DYiQCMmgZ9Yk8BK');
      assert(balance.confirmed === 51432, 'Incorrect balance from electrum');
      console.log('electrum response:', balance);

      await log('OK', 'ok');
    } catch (err: any) {
      await log(err.message, 'fail');
    }
  };

  const checkHdWallet = async () => {
    await log('starting...');
    try {
      if (!BlueElectrum.mainConnected) {
        await BlueElectrum.connectMain();
      }

      const w = new HDSegwitBech32Wallet();
      w.setSecret('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
      await w.fetchBalance();
      await w.fetchTransactions();
      assert(w.getTransactions().length > 0, 'could not fetch transactions');

      await log('OK', 'ok');
    } catch (err: any) {
      await log(err.message, 'fail');
    } finally {
      BlueElectrum.forceDisconnect();
    }
  };

  const handleClearStorage = async () => {
    if (!window.confirm('Remove this wallet and all of its data from this browser? Without the recovery phrase the funds are lost. RGB assets also need their cloud backup or a backup file.')) return;
    await closeOtherWalletPages();
    // This page keeps wallets of its own (RGB runs here, not in the background): stop them before the storage they write to goes.
    // It goes before the background: a balance poll hands the seed of this page over to it.
    await clearWalletCache();
    await BackgroundCaller.clear();
    await chrome.storage.local.clear();
    localStorage.clear();
    await wipeAllRgbData().catch(() => window.alert('The RGB data of this wallet could not be removed. Uninstall the extension to remove it.'));
    // A new document: nothing of the old wallet is left in memory, and a seed imported next cannot be handed the previous one's wallets.
    navigate('/');
    window.location.reload();
  };

  return (
    <Screen title="Settings">
      <section className="settings-group">
        <h2 className="settings-group-title">Pocket</h2>
        <div className="lz-card settings-card">
          <div className="settings-field">
            <label className="lz-label" htmlFor="account-select">
              Switch pocket:
            </label>
            <Select value={accountNumber} id="account-select" onChange={(e) => setSelectedAccount(e.target.value)}>
              <option value={0}>Pocket 0</option>
              <option value={1}>Pocket 1</option>
              <option value={2}>Pocket 2</option>
              <option value={3}>Pocket 3</option>
              <option value={4}>Pocket 4</option>
            </Select>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">App settings</h2>
        <div className="lz-card settings-card">
          {SETTING_KEYS.map((key) => {
            const config = SETTINGS_CONFIG[key as keyof typeof SETTINGS_CONFIG];
            const currentValue = settings[key as keyof typeof SETTINGS_CONFIG];

            return (
              <div key={key} className="settings-field">
                <label className="lz-label" htmlFor={`setting-${key}`}>
                  {key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1')}:
                </label>
                <Select id={`setting-${key}`} value={currentValue} onChange={(e) => handleSettingChange(key, e.target.value)}>
                  {config.options.map((option: string) => (
                    <option key={option} value={option}>
                      {option === 'never' ? 'Never' : option === 'ON' ? 'On' : option === 'OFF' ? 'Off' : option.length === 2 ? option.toUpperCase() : option.charAt(0).toUpperCase() + option.slice(1)}
                    </option>
                  ))}
                </Select>
              </div>
            );
          })}
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Backup</h2>
        <div className="lz-card settings-card">
          <Button className="lz-btn--block" onClick={() => navigate('/seed-backup')}>
            Seed Backup
          </Button>

          <Button className="lz-btn--block" onClick={handleExportRgbBackup} disabled={rgbBusy} data-testid="export-rgb-backup">
            Export RGB backup file
          </Button>
          <Button className="lz-btn--block" onClick={() => rgbFileInput.current?.click()} disabled={rgbBusy} data-testid="import-rgb-backup">
            Import RGB backup file
          </Button>
          <input
            ref={rgbFileInput}
            type="file"
            data-testid="import-rgb-backup-input"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Emptied at once: the same file picked again, after a "no" to the question, must count as a new pick.
              e.target.value = '';
              void handleImportRgbBackup(file);
            }}
          />
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Self-diagnostics</h2>
        <div className="lz-card settings-card">
          <Button className="lz-btn--block" onClick={runSelfTest}>
            test
          </Button>
          <Button className="lz-btn--block" onClick={checkHdWallet}>
            check HD wallet
          </Button>
          <div id="messages" data-testid="messages" className="diagnostics"></div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group-title">Danger zone</h2>
        <div className="lz-card settings-card">
          <Button className="lz-btn--block lz-btn--danger" data-testid="clear-storage" onClick={handleClearStorage}>
            Clear storage
          </Button>
        </div>
      </section>

      <p className="settings-version">{pck.name + ' v' + pck.version}</p>
    </Screen>
  );
};

export default SettingsPage;
