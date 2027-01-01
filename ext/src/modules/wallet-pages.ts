/**
 * Several pages of the wallet can be open at once: the side panel, which stays open, and the window with a request of a
 * site. Two open wallets would be two Arkade swap clients on the same swap records and two RGB engines on the same
 * storage, and one would go on with the seed of a wallet that the other has removed. So the pages close each other.
 * A page does not get its own messages.
 */
type PageMessage = 'panel-opened' | 'wallet-changing';

const channel = new BroadcastChannel('lz-wallet-pages');

/** Every page shares this lock for as long as it is open. */
const PAGE_LOCK = 'lz-wallet-page';

export const connectWalletPage = (): void => {
  // The side panel opens the popup page with this query, see `side_panel` in the manifest.
  const isSidePanel = new URLSearchParams(window.location.search).get('view') === 'panel';

  void navigator.locks.request(PAGE_LOCK, { mode: 'shared' }, () => new Promise(() => {}));

  channel.onmessage = ({ data }: MessageEvent<PageMessage>) => {
    // The panel opened last is the one that stays: Chrome keeps a panel per browser window. Another page stays next to it
    // only while it answers a request of a site or sets up a wallet.
    const isBusy = !isSidePanel && /^#\/(action|onboarding)/.test(window.location.hash);
    if (data === 'wallet-changing' || !isBusy) window.close();
  };

  if (isSidePanel) channel.postMessage('panel-opened' satisfies PageMessage);
};

/** Goes before every step that sets up or removes the wallet. Closes the other pages and waits until they are gone. */
export const closeOtherWalletPages = async (): Promise<void> => {
  const countPages = async () => (await navigator.locks.query()).held?.filter(({ name }) => name === PAGE_LOCK).length ?? 0;
  // A page that hangs must not hold this one forever.
  const deadline = Date.now() + 5000;
  do {
    // Every time: a page may have opened since the last one.
    channel.postMessage('wallet-changing' satisfies PageMessage);
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while ((await countPages()) > 1 && Date.now() < deadline);
};
