import { AlertTriangle, CloudUpload, Loader2 } from 'lucide-react';
import React, { useContext, useState } from 'react';

import { rgbBackupErrorText, rgbErrorText } from '@shared/class/wallets/rgb-wallet';
import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';

import { BackgroundCaller } from '../../../modules/background-caller';

// Persistent banner for the RGB backup ledger (see .agents/rgb.md).
// `onRecovered`: called after the notice has reopened or restored the wallet,
// for a page that holds an error from before.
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
  // No VSS server is configured for this build (see modules/rgb-adapter.ts):
  // retrying cannot help, so say what that means instead of offering a retry.
  const isUnavailable = isFailed && lastError?.kind === 'unavailable';
  // The cloud copy is another install's (same seed in another browser): the
  // wallet refuses to change state until this one takes that copy.
  const isConflict = isFailed && lastError?.kind === 'conflict';
  const title = isClosed ? 'The RGB wallet is not open' : isConflict ? 'RGB is paused in this browser' : isUnavailable ? 'No cloud backup yet' : isFailed ? 'Backup failed' : 'Backup pending';
  const detail = isClosed
    ? `${openError} Click to try again.`
    : isConflict
      ? 'The cloud backup of this RGB wallet no longer matches this browser, usually because the wallet was used in another one. RGB is paused here to protect your assets. Click to restore from the cloud backup.'
      : isUnavailable
        ? 'RGB assets cannot be restored from the recovery phrase alone, and this build has no cloud backup. Removing the extension or clearing browser data loses the RGB assets held here.'
        : isFailed
          ? `${pendingCount} change${pendingCount === 1 ? '' : 's'} not yet saved to backup. Tap to retry — until then, recovery on a new device may be missing recent activity.`
          : `${pendingCount} change${pendingCount === 1 ? ' is' : 's are'} syncing to backup. Usually clears within seconds.`;

  const handlePress = async () => {
    if (isRetrying || isUnavailable) return;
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
  const accent = isWarning ? '#ffb86b' : 'rgba(255, 255, 255, 0.9)';

  return (
    <div
      onClick={handlePress}
      data-testid={isClosed ? 'RgbWalletClosed' : 'RgbBackupBanner'}
      style={{
        cursor: isRetrying ? 'wait' : 'pointer',
        opacity: isRetrying ? 0.85 : 1,
        background: 'rgba(255, 255, 255, 0.06)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        borderRadius: 10,
        padding: 12,
        margin: '8px 0',
        color: 'white',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <div
          style={{
            width: 28,
            height: 28,
            borderRadius: 14,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: accent,
          }}
        >
          {isRetrying ? <Loader2 size={18} className="rgb-backup-spin" /> : isWarning ? <AlertTriangle size={18} /> : <CloudUpload size={18} />}
        </div>
        <div style={{ fontSize: 14, fontWeight: 600, flex: 1 }}>{title}</div>
      </div>
      <div style={{ fontSize: 12, color: 'rgba(255, 255, 255, 0.8)', lineHeight: '17px', paddingLeft: 38 }}>{detail}</div>
      {retryError ? <div style={{ fontSize: 12, color: '#ffb1b1', marginTop: 6, paddingLeft: 38 }}>{retryError}</div> : null}
      <style>
        {`@keyframes rgb-backup-spin { to { transform: rotate(360deg); } }
          .rgb-backup-spin { animation: rgb-backup-spin 1s linear infinite; transform-origin: center; }`}
      </style>
    </div>
  );
};

export default RgbBackupBanner;
