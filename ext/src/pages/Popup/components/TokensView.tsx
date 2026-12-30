import { ArrowDownRightIcon, SendIcon } from 'lucide-react';
import React, { useContext, useEffect, useImperativeHandle, useState, forwardRef } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';
import { useTokenBalance } from '@shared/hooks/useTokenBalance';
import { useTokenDiscovery } from '@shared/hooks/useTokenDiscovery';
import { isRgbNetwork, NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_SPARK, NETWORK_STACKS } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';
import { getNetworkLabel } from '@shared/models/network-getters';
import { formatBalance } from '@shared/modules/string-utils';

import { BackgroundCaller } from '../../../modules/background-caller';
import { LayerzStorage } from '../../../class/layerz-storage';

const TokenRow: React.FC<{ token: CachedTokenInfo; setShow: (show: boolean) => void }> = ({ token, setShow }) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const navigate = useNavigate();

  const { balance } = useTokenBalance(network, accountNumber, token.id, BackgroundCaller);

  // Accepted but not confirmed yet (RGB): shown apart from what can be spent.
  const pendingBalance = token.pendingBalance && token.pendingBalance !== '0' ? formatBalance(token.pendingBalance, token.decimals, token.decimals) : undefined;

  useEffect(() => {
    if (!balance && !token.balance && !pendingBalance) return;
    setShow(true);
  }, [token, balance, pendingBalance, setShow]);

  if (!balance && !token.balance && !pendingBalance) return null;

  const formattedBalance = formatBalance(balance ?? token.balance ?? '0', token.decimals, token.decimals);

  // An RGB asset moves by payment request: the EVM token screen cannot send it, and the bitcoin address of the plain
  // receive screen cannot receive it.
  const rgbState = isRgbNetwork(network) ? { assetId: token.id } : undefined;

  const navigateToSendToken = () => {
    if (rgbState) return navigate('/send-rgb', { state: rgbState });
    if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) return navigate(`/send-liquid?assetId=${token.id}`);
    if (network === NETWORK_STACKS || network === NETWORK_SPARK || network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET)
      return navigate('/send-token-stacks', { state: { tokenPublicKey: token.id } });
    navigate('/send-token-evm', { state: { contractAddress: token.id } });
  };

  // displaying token only if its balance is above the threshold. Threshold is arbitrary atm, probably
  // should be configurable per token
  if (+formattedBalance === 0 && !pendingBalance) return null;

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: 12,
        border: '1px solid #e0e0e0',
        borderRadius: 8,
        margin: '4px 8px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <span style={{ fontWeight: 700, fontSize: 14 }}>{token.name}</span>
        <span style={{ marginLeft: 5, color: '#888', fontSize: 14 }}>({getNetworkLabel(network)})</span>
      </div>

      <span style={{ fontSize: 14, marginLeft: 'auto', marginRight: 16 }}>
        <span style={{ fontWeight: 'bold' }}>{token.symbol}</span> {balance ? formattedBalance : ''}
        {pendingBalance ? <span style={{ color: '#888', marginLeft: 6 }}>+{pendingBalance} pending</span> : null}
      </span>
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          onClick={navigateToSendToken}
          title="Send"
          style={{
            border: 'none',
            background: 'white',
            padding: 6,
            cursor: 'pointer',
            color: '#666',
            display: 'flex',
            alignItems: 'center',
            borderRadius: 4,
          }}
        >
          <SendIcon size={16} />
        </button>
        <button
          onClick={() => navigate(rgbState ? '/receive-rgb-token' : '/receive', { state: rgbState })}
          title="Receive"
          style={{
            border: 'none',
            background: 'white',
            padding: 6,
            cursor: 'pointer',
            color: '#666',
            display: 'flex',
            alignItems: 'center',
            borderRadius: 4,
          }}
        >
          <ArrowDownRightIcon size={16} />
        </button>
      </div>
    </div>
  );
};

const TokensView = forwardRef<{ refresh: () => void }>((props, ref) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { tokenList, error, mutate } = useTokenDiscovery(network, accountNumber, BackgroundCaller, LayerzStorage);
  const { openError: rgbWalletClosed } = useRgbBackupStatus(network, accountNumber, BackgroundCaller);
  const [show, setShow] = useState(false);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutate();
    },
  }));

  // An RGB wallet that did not open: the notice on Home says why, and there
  // is nothing to list.
  if (rgbWalletClosed) return null;

  if (error) {
    return (
      <div style={{ padding: 10, marginTop: 10 }}>
        <h2 style={{ fontSize: 18, fontWeight: 'bold', marginBottom: 10, textAlign: 'center' }}>Tokens</h2>
        <div style={{ textAlign: 'center', padding: 20, color: 'red' }}>Error: {error.message}</div>
      </div>
    );
  }

  if (tokenList.length === 0) {
    return null;
  }

  return (
    <div style={{ padding: 10, marginTop: 10, display: !show ? 'none' : 'block' }}>
      <h2 style={{ fontSize: 18, fontWeight: 'bold', marginBottom: 10, textAlign: 'center' }}>Tokens</h2>
      <div>
        {tokenList.map((token) => (
          <TokenRow key={token.id} token={token} setShow={setShow} />
        ))}
      </div>
    </div>
  );
});

TokensView.displayName = 'TokensView';

export default TokensView;
