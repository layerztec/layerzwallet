import { AlertTriangle, CloudUpload, Loader2 } from 'lucide-react';
import React, { useContext, useState } from 'react';

import { rgbBackupErrorText, rgbErrorText } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';

import { BackgroundCaller } from '../../../modules/background-caller';

import './RgbBackupBanner.css';

// Persistent banner for the RGB backup ledger (see .agents/rgb.md). `onRecovered`: called after the notice has
// reopened or restored the wallet, for a page that holds an error from before.
const RgbBackupBanner: React.FC<{ onRecovered?: () => void }> = ({ onRecovered }) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { status, pendingCount, lastError, retry, restoreFromCloud, openError, reopen } = useRgbBackupStatus(network, accountNumber, BackgroundCaller);
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  // The wallet did not open at all: there is no backup state to show, only why.
  const isClosed = openError !== null;
  if (status === 'synced' && !isClosed) return null;

  const isFailed = status === 'failed';
  // The cloud copy is another install's (same seed in another browser): the wallet refuses to change state until this one takes that copy.
  const isConflict = isFailed && lastError?.kind === 'conflict';
  const title = isClosed ? 'The RGB wallet is not open' : isConflict ? 'RGB is paused in this browser' : isFailed ? 'Backup failed' : 'Backup pending';
  const detail = isClosed
    ? `${openError} Click to try again.`
    : isConflict
      ? 'The cloud backup of this RGB wallet no longer matches this browser, usually because the wallet was used in another one. RGB is paused here to protect your assets. Click to restore from the cloud backup.'
      : isFailed
        ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} not yet saved to backup. Tap to retry — until then, recovery on a new device may be missing recent activity.`
        : `${pendingCount} change${pendingCount === 1 ? ' is' : 's are'} syncing to backup. Usually clears within seconds.`;

  const handlePress = async () => {
    if (isRetrying) return;
    if (isClosed) {
      setIsRetrying(true);
      try {
        await reopen();
        onRecovered?.();
      } finally {
        setIsRetrying(false);
      }
      return;
    }
    if (isConflict) {
      if (!window.confirm('Replace the RGB wallet in this browser with the cloud backup? Anything this browser did after the two copies parted is lost. Use an RGB wallet in one place at a time.'))
        return;
      setIsRetrying(true);
      setRetryError(null);
      try {
        await restoreFromCloud();
        onRecovered?.();
      } catch (e: any) {
        setRetryError(`Restore failed: ${rgbErrorText(e, 'Unknown error.')}`);
      } finally {
        setIsRetrying(false);
      }
      return;
    }
    setIsRetrying(true);
    setRetryError(null);
    try {
      const ok = await retry();
      if (!ok) setRetryError(rgbBackupErrorText(lastError));
    } catch (e: any) {
      setRetryError(rgbErrorText(e, 'Unknown error.'));
    } finally {
      setIsRetrying(false);
    }
  };

  const isWarning = isFailed || isClosed;
  const className = ['rgb-backup-banner', isWarning ? 'rgb-backup-banner--warning' : '', isRetrying ? 'rgb-backup-banner--busy' : ''].filter(Boolean).join(' ');

  return (
    <div onClick={handlePress} data-testid={isClosed ? 'RgbWalletClosed' : 'RgbBackupBanner'} className={className}>
      <div className="rgb-backup-banner-icon">{isRetrying ? <Loader2 size={18} className="rgb-backup-banner-spin" /> : isWarning ? <AlertTriangle size={18} /> : <CloudUpload size={18} />}</div>
      <div className="rgb-backup-banner-text">
        <div className="rgb-backup-banner-title">{title}</div>
        <div className="rgb-backup-banner-detail">{detail}</div>
        {retryError ? <div className="rgb-backup-banner-error">{retryError}</div> : null}
      </div>
    </div>
  );
};

export default RgbBackupBanner;
