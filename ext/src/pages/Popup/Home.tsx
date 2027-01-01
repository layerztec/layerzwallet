import { ArrowDownLeft, ArrowUpRight, ChevronDown, Info, RefreshCw, Repeat, Settings } from 'lucide-react';
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { getNetworkPrimaryColor } from '@shared/constants/Colors';
import { accountItems, AccountNumberContext, MCP_BALANCE_ACCOUNT_NUMBER } from '@shared/hooks/AccountNumberContext';
import { NetworkContext, STORAGE_SELECTED_NETWORK } from '@shared/hooks/NetworkContext';
import { useAvailableNetworks } from '@shared/hooks/useAvailableNetworks';
import { getIsEVM, getKnowMoreUrl, getNetworkLabel } from '@shared/models/network-getters';
import { RGB_USDT_MAINNET } from '@shared/models/rgb-usdt';
import { RGB_SEPARATE_WALLETS_NOTE } from '@shared/modules/rgb-keys';
import { getSwapPairs } from '@shared/models/swap-providers-list';
import { USDT_TOKENS } from '@shared/models/token-list';
import { sleep } from '@shared/modules/sleep';
import {
  isRgbNetwork,
  NETWORK_ARK,
  NETWORK_ARK_MUTINYNET,
  NETWORK_BITCOIN,
  NETWORK_LIGHTNING,
  NETWORK_LIQUID,
  NETWORK_LIQUID_TESTNET,
  NETWORK_RGB,
  NETWORK_RGB_TESTNET,
  NETWORK_ROOTSTOCK,
  NETWORK_SPARK,
  NETWORK_STACKS,
  NETWORK_USDT,
  Networks,
} from '@shared/types/networks';
import { SO_LIQUID_USDT, SO_ROOTSTOCK_USDT, SwapPair, SwapPlatform } from '@shared/types/swap';

import { ActionSheet, ActionSheetAction } from '../../components/ActionSheet';
import { DropdownSelect } from '../../components/DropdownSelect';
import { NetworkDropdownLabel } from '../../components/NetworkDropdownLabel';
import { AccountPocketIcon, AccountPocketOptionLabel } from '../../components/home/AccountPocketIcon';
import { HomeActionButton } from '../../components/home/HomeActionButton';
import { RadialGradientScreen } from '../../components/home/RadialGradientScreen';
import { BackgroundCaller } from '../../modules/background-caller';
import { getNetworkImageUrl } from '../../utils/network-assets';
import Balance from './components/Balance';
import NftsView from './components/NftsView';
import PartnersView from './components/PartnersView';
import RgbBackupBanner from './components/RgbBackupBanner';
import SwapInterfaceView from './components/SwapInterfaceView';
import SwapListView from './components/SwapListView';
import TokensView from './components/TokensView';
import { ReceiveLightningProps } from './ReceiveLightning';
import { SendLightningProps } from './SendLightning';
import './Home.css';

// The pockets of a person. The agent's pocket belongs to the desktop app.
const pockets = accountItems.filter((item) => item.accountNumber !== MCP_BALANCE_ACCOUNT_NUMBER);

const Home: React.FC = () => {
  const navigate = useNavigate();

  const { network, setNetwork, reloadNetwork } = useContext(NetworkContext);
  const { accountNumber, setAccountNumber } = useContext(AccountNumberContext);
  const [menu, setMenu] = useState<{ title: string; actions: ActionSheetAction[] } | null>(null);
  const [swapPairs, setSwapPairs] = useState<SwapPair[]>([]);
  const [showSwapInterface, setShowSwapInterface] = useState<boolean>(false);
  const [swapFromNetwork, setSwapFromNetwork] = useState<typeof SO_LIQUID_USDT | typeof SO_ROOTSTOCK_USDT | Networks>(network);
  const availableNetworks = useAvailableNetworks();
  const balanceRef = useRef<{ refresh: () => void }>(null);
  const tokensViewRef = useRef<{ refresh: () => void }>(null);
  const nftsViewRef = useRef<{ refresh: () => void }>(null);
  const swapListRef = useRef<{ refresh: () => void }>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSwapPairs(getSwapPairs(network, SwapPlatform.EXT));
    setShowSwapInterface(false);
    setSwapFromNetwork(network);
  }, [network]);

  // A site can switch the network while the side panel is open. Only Home follows it: a send or a swap under way keeps its
  // network. Sites know EVM networks only, so any other network stays as the user picked it, and a hidden one stays hidden.
  useEffect(() => {
    if (!getIsEVM(network) || showSwapInterface) return;
    let isActive = true;
    const follow = () => void reloadNetwork((selected) => isActive && getIsEVM(selected) && availableNetworks.includes(selected));
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (STORAGE_SELECTED_NETWORK in changes) follow();
    };
    follow();
    chrome.storage.local.onChanged.addListener(onStorageChanged);
    return () => {
      isActive = false;
      chrome.storage.local.onChanged.removeListener(onStorageChanged);
    };
  }, [network, reloadNetwork, showSwapInterface, availableNetworks]);

  const handleReceive = () => {
    if (network === NETWORK_RGB || network === NETWORK_RGB_TESTNET) {
      navigate('/receive-rgb-token');
      return;
    }
    navigate('/receive');
  };

  const handleSend = () => {
    switch (network) {
      case NETWORK_BITCOIN:
        navigate('/send-btc');
        break;
      case NETWORK_SPARK:
      case NETWORK_ARK_MUTINYNET:
      case NETWORK_ARK:
      case NETWORK_STACKS:
        navigate('/send-account-based');
        break;
      case NETWORK_LIQUID:
      case NETWORK_LIQUID_TESTNET:
        navigate('/send-liquid');
        break;
      case NETWORK_LIGHTNING:
        navigate('/send-lightning');
        break;
      case NETWORK_RGB:
      case NETWORK_RGB_TESTNET:
        navigate('/send-rgb');
        break;
      default:
        navigate('/send-evm');
    }
  };

  const handleReceiveLightningOnSpark = () => {
    const state: ReceiveLightningProps = { network: NETWORK_SPARK };
    navigate('/receive-lightning', { state });
  };

  const handleReceiveLightningOnArk = () => {
    const state: ReceiveLightningProps = { network: NETWORK_ARK };
    navigate('/receive-lightning', { state });
  };

  const handleSendLightningOnSpark = () => {
    const state: SendLightningProps = { network: NETWORK_SPARK };
    navigate('/send-lightning', { state });
  };

  const handleSendLightningOnArk = () => {
    const state: SendLightningProps = { network: NETWORK_ARK };
    navigate('/send-lightning', { state });
  };

  const handleSwapClick = () => {
    setSwapFromNetwork(network);
    setShowSwapInterface(true);
  };

  const handleSwapTokenViaLiquid = () => {
    setSwapFromNetwork(SO_LIQUID_USDT);
    setShowSwapInterface(true);
  };

  const handleSwapTokenViaRootstock = () => {
    setSwapFromNetwork(SO_ROOTSTOCK_USDT);
    setShowSwapInterface(true);
  };

  const handleSendUSDTViaRootstock = (contractAddress: string) => () => {
    setNetwork(NETWORK_ROOTSTOCK);
    const state = { contractAddress };
    navigate('/send-token-evm', { state });
  };

  const handleSendUSDTViaLiquid = () => {
    setNetwork(NETWORK_LIQUID);
    navigate(`/send-liquid?assetId=${USDT_TOKENS[NETWORK_LIQUID][0]}`);
  };

  // USDT on Bitcoin (an RGB asset).
  const openRgbUsdt = (path: string) => () => {
    setNetwork(RGB_USDT_MAINNET.network);
    navigate(path, { state: { assetId: RGB_USDT_MAINNET.assetId } });
  };

  const handleReceiveUSDTViaRootstock = () => {
    setNetwork(NETWORK_ROOTSTOCK);
    navigate('/receive');
  };

  const handleReceiveUSDTViaLiquid = () => {
    setNetwork(NETWORK_LIQUID);
    navigate('/receive');
  };

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      balanceRef.current?.refresh();
      tokensViewRef.current?.refresh();
      nftsViewRef.current?.refresh();
      swapListRef.current?.refresh();
      await sleep(3000); // wait for 3 seconds to simulate a refresh
    } finally {
      setRefreshing(false);
    }
  }, []);

  // A pocket chosen in Settings that has no name of its own still shows as selected.
  const pocket = pockets.find((item) => item.accountNumber === accountNumber) ?? { ...pockets[0], accountNumber, name: `Pocket ${accountNumber}` };
  const pocketOptions = pockets.some((item) => item.accountNumber === accountNumber) ? pockets : [...pockets, pocket];
  const networkIconUrl = getNetworkImageUrl(network);
  const networkAccentColor = getNetworkPrimaryColor(network);
  const knowMoreUrl = getKnowMoreUrl(network);

  const sendActions: ActionSheetAction[] | null =
    network === NETWORK_LIGHTNING
      ? [
          { label: 'Send via Spark', onClick: handleSendLightningOnSpark },
          { label: 'Send via Arkade', onClick: handleSendLightningOnArk },
        ]
      : network === NETWORK_USDT
        ? [
            { label: 'Send USDT via Rootstock', onClick: handleSendUSDTViaRootstock(USDT_TOKENS[NETWORK_ROOTSTOCK][0]) },
            { label: 'Send USDT0 via Rootstock', onClick: handleSendUSDTViaRootstock(USDT_TOKENS[NETWORK_ROOTSTOCK][1]) },
            { label: 'Send rUSDT via Rootstock', onClick: handleSendUSDTViaRootstock(USDT_TOKENS[NETWORK_ROOTSTOCK][2]) },
            { label: 'Send USDT via Liquid', onClick: handleSendUSDTViaLiquid },
            { label: 'Send USDT via Bitcoin', onClick: openRgbUsdt('/send-rgb') },
          ]
        : null;

  const receiveActions: ActionSheetAction[] | null =
    network === NETWORK_LIGHTNING
      ? [
          { label: 'Receive on Spark', onClick: handleReceiveLightningOnSpark },
          { label: 'Receive via Arkade', onClick: handleReceiveLightningOnArk },
        ]
      : network === NETWORK_USDT
        ? [
            { label: 'Receive via Rootstock', onClick: handleReceiveUSDTViaRootstock },
            { label: 'Receive via Liquid', onClick: handleReceiveUSDTViaLiquid },
            { label: 'Receive via Bitcoin', onClick: openRgbUsdt('/receive-rgb-token') },
          ]
        : null;

  // On the USDT layer the swap starts from one of the chains that hold it.
  const swapActions: ActionSheetAction[] | null =
    network === NETWORK_USDT
      ? [
          ...(getSwapPairs(SO_LIQUID_USDT, SwapPlatform.EXT).length > 0 ? [{ label: 'Swap USDT on Liquid', onClick: handleSwapTokenViaLiquid }] : []),
          ...(getSwapPairs(SO_ROOTSTOCK_USDT, SwapPlatform.EXT).length > 0 ? [{ label: 'Swap USDT on Rootstock', onClick: handleSwapTokenViaRootstock }] : []),
        ]
      : null;
  const canSwap = swapActions ? swapActions.length > 0 : swapPairs.length > 0;

  return (
    <RadialGradientScreen network={network} className="home-screen">
      <header className="home-header">
        <DropdownSelect
          className="home-pocket"
          testId="pocket-switcher"
          triggerTestId="PocketSwitcherTrigger"
          value={accountNumber}
          options={pocketOptions.map((item) => ({ value: item.accountNumber, label: <AccountPocketOptionLabel item={item} />, testId: `pocket-option-${item.accountNumber}` }))}
          onChange={setAccountNumber}
          ariaLabel="Switch pocket"
          menuAccentColor={networkAccentColor}
          renderTrigger={() => (
            <>
              <AccountPocketIcon item={pocket} variant="header" />
              <span className="home-pocket-label">{pocket.name}</span>
              <ChevronDown size={16} color="rgba(255, 255, 255, 0.8)" aria-hidden />
            </>
          )}
        />

        <div className="home-header-actions">
          <button type="button" className="home-icon-button" onClick={handleRefresh} disabled={refreshing} title="Refresh" aria-label="Refresh" data-testid="refresh-button">
            <RefreshCw size={22} className={refreshing ? 'animate-spin' : undefined} />
          </button>
          <button type="button" className="home-icon-button" onClick={() => navigate('/settings')} aria-label="Settings" data-testid="settings-button">
            <Settings size={24} />
          </button>
        </div>
      </header>

      <div className="home-scroll">
        <div className="home-network-row">
          <DropdownSelect
            className="home-network-pill"
            testId={`selectedNetwork-${network}`}
            triggerTestId="NetworkSwitcherTrigger"
            value={network}
            options={availableNetworks.map((n) => ({ value: n, label: <NetworkDropdownLabel network={n} />, testId: `network-option-${n}` }))}
            onChange={(n: Networks) => setNetwork(n)}
            ariaLabel="Switch network"
            menuAccentColor={networkAccentColor}
            renderTrigger={() => (
              <>
                <span className="home-network-icon" aria-hidden>
                  {networkIconUrl ? <img src={networkIconUrl} alt="" /> : null}
                </span>
                <span className="home-network-name">{getNetworkLabel(network)}</span>
                <span className="home-pill-chevron" aria-hidden />
              </>
            )}
          />
          {knowMoreUrl ? (
            <a className="home-learn-link" href={knowMoreUrl} target="_blank" rel="noopener noreferrer">
              <span>Learn about {getNetworkLabel(network)}</span>
              <Info size={15} aria-hidden />
            </a>
          ) : null}
        </div>

        <Balance ref={balanceRef} network={network} accountNumber={accountNumber} BackgroundCaller={BackgroundCaller} />

        <RgbBackupBanner />
        {isRgbNetwork(network) ? (
          <p className="home-rgb-note" data-testid="RgbSeparateWalletsNote">
            {RGB_SEPARATE_WALLETS_NOTE}
          </p>
        ) : null}

        <div className="home-actions">
          <HomeActionButton title="Receive" icon={ArrowDownLeft} onClick={receiveActions ? () => setMenu({ title: 'Receive', actions: receiveActions }) : handleReceive} testId="ReceiveButton" />
          <HomeActionButton title="Send" icon={ArrowUpRight} onClick={sendActions ? () => setMenu({ title: 'Send', actions: sendActions }) : handleSend} testId="SendButton" />
          {canSwap ? <HomeActionButton title="Swap" icon={Repeat} onClick={swapActions ? () => setMenu({ title: 'Swap', actions: swapActions }) : handleSwapClick} testId="SwapButton" /> : null}
        </div>

        {showSwapInterface ? (
          <SwapInterfaceView fromNetwork={swapFromNetwork} />
        ) : (
          <>
            <PartnersView />
            <TokensView ref={tokensViewRef} />
            <NftsView ref={nftsViewRef} />
          </>
        )}

        <SwapListView ref={swapListRef} />
      </div>

      {menu ? <ActionSheet title={menu.title} network={network} actions={menu.actions} onClose={() => setMenu(null)} /> : null}
    </RadialGradientScreen>
  );
};

export default Home;
