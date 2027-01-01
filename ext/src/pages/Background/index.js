import '../../modules/breeze-adapter'; // needed to be imported before we can use BreezWallet
import '../../modules/error-handler';
import { handleMessage } from '../../modules/background-message-controller';
import { setArkadeLightningEnabled } from '@shared/class/wallets/ark-wallet';

// The popup page builds its own Arkade wallets and is where Lightning is used, so it owns the swap
// client. A second client here would drive the same swap records from another JS context, where
// the repository's queue cannot make funding claims atomic.
setArkadeLightningEnabled(false);

console.log('LZ background script running...');
chrome.runtime.onMessage.addListener(handleMessage);

// The toolbar icon opens the side panel. A browser without this API opens `default_popup` instead.
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);
