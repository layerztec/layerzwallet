import BN from 'bignumber.js';
import { ShoppingCartIcon } from 'lucide-react';
import React, { useContext, useEffect, useImperativeHandle, useMemo, useState, forwardRef } from 'react';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { useAccountBalance } from '@shared/hooks/useAccountBalance';
import { useAvailableNetworks } from '@shared/hooks/useAvailableNetworks';
import { useBalance } from '@shared/hooks/useBalance';
import { useExchangeRate } from '@shared/hooks/useExchangeRate';
import { useTokenBalance } from '@shared/hooks/useTokenBalance';
import { useTokenDiscovery } from '@shared/hooks/useTokenDiscovery';
import { AllNetworkInfos } from '@shared/models/all-network-infos';
import { fiatOnRamp } from '@shared/models/fiat-on-ramp';
import { RGB_USDT_MAINNET as rgbUsdt } from '@shared/models/rgb-usdt';
import { getDecimalsByNetwork, getIsTestnet, getNetworkLabel, getTickerByNetwork } from '@shared/models/network-getters';
import { USDT_TOKENS } from '@shared/models/token-list';
import { formatBalance, formatFiatBalance } from '@shared/modules/string-utils';
import { IBackgroundCaller } from '@shared/types/IBackgroundCaller';
import { NETWORK_ARK, NETWORK_BITCOIN, NETWORK_LIGHTNING, NETWORK_LIQUID, NETWORK_ROOTSTOCK, NETWORK_SPARK, NETWORK_USDT, Networks } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';
import { LayerzStorage } from '../../../class/layerz-storage';
import { Button } from '../DesignSystem';
import '../Home.css';

interface BalanceProps {
  network: Networks;
  accountNumber: number;
  BackgroundCaller: IBackgroundCaller;
}

type TTokenBalances = Record<string, string>;

const TestnetWarning: React.FC<{ network: Networks }> = ({ network }) => (getIsTestnet(network) ? <div className="home-testnet-warning">Testnet. Coins have no value</div> : null);

/** The big number. It shrinks as it gets longer (see `.home-balance-value`). */
const BalanceAmount: React.FC<{ value: string; ticker: string }> = ({ value, ticker }) => (
  <div className="home-balance-amount" style={{ ['--balance-chars' as string]: Math.max(value.length, 6), ['--ticker-chars' as string]: ticker.length }}>
    <span id="home-balance" className="home-balance-value">
      {value}
    </span>{' '}
    <span className="home-balance-ticker">{ticker}</span>
  </div>
);

const PocketBalance: React.FC<{ accountBalance?: string }> = ({ accountBalance }) => (
  <div id="pocket-balance" className="home-pocket-balance">
    Pocket balance: {accountBalance ? formatBalance(accountBalance, getDecimalsByNetwork(NETWORK_BITCOIN), 8) : ''} {getTickerByNetwork(NETWORK_BITCOIN)}
  </div>
);
type TTokenMap = Record<string, CachedTokenInfo>;

// Default balance component for regular networks
const BalanceDefault = forwardRef<{ refresh: () => void }, BalanceProps>(({ network, accountNumber, BackgroundCaller }, ref) => {
  const { balance, mutate } = useBalance(network, accountNumber, BackgroundCaller);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutate();
    },
  }));
  const { exchangeRate } = useExchangeRate(network, 'USD');
  const availableNetworks = useAvailableNetworks();
  const { accountBalance } = useAccountBalance(accountNumber, availableNetworks);
  const ticker = getTickerByNetwork(network);
  const canBuyWithFiat = fiatOnRamp?.[network]?.canBuyWithFiat;

  const [displayBalance, displaySubBalance] = useMemo(() => {
    const decimals = getDecimalsByNetwork(network);
    if (!balance) return [`—`, '—'];
    const formattedBalance = formatBalance(balance, decimals);
    if (!exchangeRate) return [formattedBalance, '—'];
    const usdValue = formatFiatBalance(balance, decimals, exchangeRate);
    return [formattedBalance, usdValue];
  }, [network, balance, exchangeRate]);

  const handleBuyClick = () => {
    BackgroundCaller.getAddress(network, accountNumber).then((addressResponse: string) => {
      if (addressResponse) {
        window.open(`https://layerztec.github.io/website/onramp/?address=${addressResponse}&network=${network}`, '_blank');
      }
    });
  };

  return (
    <div className="home-balance">
      <TestnetWarning network={network} />
      <BalanceAmount value={displayBalance} ticker={ticker} />
      <div className="home-balance-fiat">{displaySubBalance !== '—' ? `$${displaySubBalance}` : '—'}</div>
      <PocketBalance accountBalance={accountBalance} />
      {canBuyWithFiat ? (
        <Button className="home-balance-buy" onClick={handleBuyClick}>
          <ShoppingCartIcon size={18} /> Buy
        </Button>
      ) : null}
    </div>
  );
});

BalanceDefault.displayName = 'BalanceDefault';

const BalanceLightning = forwardRef<{ refresh: () => void }, BalanceProps>(({ network, accountNumber, BackgroundCaller }, ref) => {
  const availableNetworks = useAvailableNetworks();
  const { accountBalance } = useAccountBalance(accountNumber, availableNetworks);

  // Lightning network aggregates balances from Spark and Ark networks
  // Each underlying network has its own balance and exchange rate
  // Multiple useBalance hooks are needed since each network manages separate state
  const { balance: sparkBalance, mutate: mutateSpark } = useBalance(NETWORK_SPARK, accountNumber, BackgroundCaller);
  const { balance: arkBalance, mutate: mutateArk } = useBalance(NETWORK_ARK, accountNumber, BackgroundCaller);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutateSpark();
      mutateArk();
    },
  }));
  const { exchangeRate: sparkExchangeRate } = useExchangeRate(NETWORK_SPARK, 'USD');
  const { exchangeRate: arkExchangeRate } = useExchangeRate(NETWORK_ARK, 'USD');

  const ticker = getTickerByNetwork(network);
  const decimals = getDecimalsByNetwork(network);

  const [displayBalance, displaySubBalance] = useMemo<[string, string]>(() => {
    if (sparkBalance === undefined || arkBalance === undefined) return ['—', '—'];
    const totalBalance = BN(sparkBalance).plus(arkBalance).toString();
    const formattedBalance = formatBalance(totalBalance, decimals);
    if (sparkExchangeRate === undefined || arkExchangeRate === undefined) return [formattedBalance, '—'];
    const totalUsdValue = BN(sparkBalance).times(sparkExchangeRate).plus(BN(arkBalance).times(arkExchangeRate)).dividedBy(BN(10).pow(decimals)).toFixed(2);
    return [formattedBalance, totalUsdValue];
  }, [sparkBalance, arkBalance, decimals, sparkExchangeRate, arkExchangeRate]);

  const rows = useMemo(() => {
    const networks = [NETWORK_SPARK, NETWORK_ARK];

    return networks.map((net) => {
      let balance: string | undefined;
      let exchangeRate: number | undefined;
      if (net === NETWORK_ARK) {
        balance = arkBalance;
        exchangeRate = arkExchangeRate;
      } else if (net === NETWORK_SPARK) {
        balance = sparkBalance;
        exchangeRate = sparkExchangeRate;
      }

      const formattedBalance = balance !== undefined ? formatBalance(balance, Number(getDecimalsByNetwork(net)), 8) : '—';
      const formattedFiatBalance = exchangeRate !== undefined && balance !== undefined ? '$' + formatFiatBalance(balance, Number(getDecimalsByNetwork(net)), Number(exchangeRate)) : '$—';
      const networkTicker = getTickerByNetwork(net);
      const networkName = getNetworkLabel(net);

      return (
        <div key={net} className="lz-row">
          <span className="lz-row-label">{networkName}</span>
          <span className="lz-row-value">
            {formattedBalance} {networkTicker} · {formattedFiatBalance} USD
          </span>
        </div>
      );
    });
  }, [sparkBalance, arkBalance, sparkExchangeRate, arkExchangeRate]);

  const handleBuyClick = () => {
    BackgroundCaller.getAddress(network, accountNumber).then((addressResponse: string) => {
      if (addressResponse) {
        window.open(`https://layerztec.github.io/website/onramp/?address=${addressResponse}&network=${network}`, '_blank');
      }
    });
  };

  return (
    <div className="home-balance">
      <TestnetWarning network={network} />
      <BalanceAmount value={displayBalance} ticker={ticker} />
      <div className="home-balance-fiat">{displaySubBalance !== '—' ? `$${displaySubBalance}` : '—'}</div>
      <PocketBalance accountBalance={accountBalance} />
      <div className="home-balance-parts lz-card">{rows}</div>
      {fiatOnRamp?.[network]?.canBuyWithFiat ? (
        <Button className="home-balance-buy" onClick={handleBuyClick}>
          <ShoppingCartIcon size={18} /> Buy
        </Button>
      ) : null}
    </div>
  );
});

BalanceLightning.displayName = 'BalanceLightning';

// Component for individual USDT token balance row
const USDTTokenRow: React.FC<{
  network: Networks;
  token: CachedTokenInfo;
  setTokenBalances: React.Dispatch<React.SetStateAction<TTokenBalances>>;
  BackgroundCaller: IBackgroundCaller;
}> = ({ network, token, setTokenBalances, BackgroundCaller }) => {
  const { accountNumber } = useContext(AccountNumberContext);
  const { balance } = useTokenBalance(network, accountNumber, token.id, BackgroundCaller);

  const formattedBalance = formatBalance(balance ?? token.balance ?? '0', token.decimals);

  useEffect(() => {
    if (balance === undefined) return;
    setTokenBalances((prev) => ({ ...prev, [token.id]: balance }));
  }, [balance, token.id, setTokenBalances]);

  return (
    <div className="lz-row">
      <span className="lz-row-label">{token.name}</span>
      <span className="lz-row-value">
        {token.symbol}
        {formattedBalance}
      </span>
    </div>
  );
};

// Balance component for USDT network (aggregates tokens from Rootstock and Liquid)
const BalanceUsdt = forwardRef<{ refresh: () => void }, BalanceProps>(({ network, accountNumber, BackgroundCaller }, ref) => {
  const availableNetworks = useAvailableNetworks();
  const { accountBalance } = useAccountBalance(accountNumber, availableNetworks);
  const { tokenList: rsTokenListOrig, mutate: mutateRsTokens } = useTokenDiscovery(NETWORK_ROOTSTOCK, accountNumber, BackgroundCaller, LayerzStorage);
  const { tokenList: liquidTokenListOrig, mutate: mutateLiquidTokens } = useTokenDiscovery(NETWORK_LIQUID, accountNumber, BackgroundCaller, LayerzStorage);
  const [tokenBalances, setTokenBalances] = useState<TTokenBalances>({});
  const ticker = getTickerByNetwork(network);
  // USDT on Bitcoin comes from the allowlist, not from discovery: the row is there before the first receive, and a look-alike asset never gets in.

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutateRsTokens();
      mutateLiquidTokens();
    },
  }));

  const tokenMap = useMemo<TTokenMap>(() => {
    const map: TTokenMap = {};
    for (const token of rsTokenListOrig) {
      map[token.id] = token;
    }
    for (const token of liquidTokenListOrig) {
      map[token.id] = token;
    }
    map[rgbUsdt.assetId] = {
      id: rgbUsdt.assetId,
      chainId: AllNetworkInfos[rgbUsdt.network].chainId,
      name: 'USDT on Bitcoin',
      symbol: '$',
      decimals: rgbUsdt.decimals,
      balance: '0',
    };
    return map;
  }, [rsTokenListOrig, liquidTokenListOrig]);

  const displayBalance = useMemo(() => {
    let b = BN(0);
    for (const [id, balance] of Object.entries(tokenBalances)) {
      if (!tokenMap[id]) continue;
      b = b.plus(BN(balance).dividedBy(10 ** tokenMap[id].decimals));
    }
    return b.toFixed(2);
  }, [tokenBalances, tokenMap]);

  const rows = useMemo(() => {
    const result = [];
    for (const network of [NETWORK_LIQUID, NETWORK_ROOTSTOCK]) {
      const tokens = USDT_TOKENS[network];
      for (const token of tokens) {
        if (!tokenMap[token]) continue;
        result.push(<USDTTokenRow key={token} network={network as Networks} token={tokenMap[token]} setTokenBalances={setTokenBalances} BackgroundCaller={BackgroundCaller} />);
      }
    }
    if (tokenMap[rgbUsdt.assetId]) {
      result.push(<USDTTokenRow key={rgbUsdt.assetId} network={rgbUsdt.network} token={tokenMap[rgbUsdt.assetId]} setTokenBalances={setTokenBalances} BackgroundCaller={BackgroundCaller} />);
    }
    return result;
  }, [tokenMap, BackgroundCaller]);

  return (
    <div className="home-balance">
      <TestnetWarning network={network} />
      <BalanceAmount value={displayBalance} ticker={ticker} />
      <PocketBalance accountBalance={accountBalance} />
      {rows.length > 0 ? <div className="home-balance-parts lz-card">{rows}</div> : null}
    </div>
  );
});

BalanceUsdt.displayName = 'BalanceUsdt';

// Main component that routes to the appropriate balance view
const Balance = forwardRef<{ refresh: () => void }, BalanceProps>(({ network, accountNumber, BackgroundCaller }, ref) => {
  if (network === NETWORK_LIGHTNING) {
    return <BalanceLightning ref={ref} network={network} accountNumber={accountNumber} BackgroundCaller={BackgroundCaller} />;
  }
  if (network === NETWORK_USDT) {
    return <BalanceUsdt ref={ref} network={network} accountNumber={accountNumber} BackgroundCaller={BackgroundCaller} />;
  }
  return <BalanceDefault ref={ref} network={network} accountNumber={accountNumber} BackgroundCaller={BackgroundCaller} />;
});

Balance.displayName = 'Balance';

export default Balance;
