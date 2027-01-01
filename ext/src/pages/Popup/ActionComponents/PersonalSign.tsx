import { Globe } from 'lucide-react';
import React, { useContext, useState } from 'react';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { AskMnemonicContext } from '../../../hooks/AskMnemonicContext';
import { Messenger } from '../../../modules/messenger';
import { Screen } from '../../../components/Screen';
import { Button, WideButton } from '../DesignSystem';
import { EvmWallet } from '@shared/class/evm-wallet';

import '../Action.css';

interface PersonalSignArgs {
  params: any[];
  id: number;
  from: string;
}

/**
 * This screen and such are basically single purpose popups that are supposed to get some sort of response from the user
 * and post data back via a message (there's a content script on the other end that will fulfill the promise for a web3 provider)
 */
export function PersonalSign(args: PersonalSignArgs) {
  const { accountNumber } = useContext(AccountNumberContext);
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const onAllowClick = async () => {
    setIsLoading(true);
    await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
    try {
      const params = args.params;
      let payload = '';
      if (Array.isArray(params)) {
        payload = params[0];
      }

      const mnemonic = await askMnemonic();
      const e = new EvmWallet();
      const bytes = await e.signPersonalMessage(payload, mnemonic, accountNumber);

      const id = args.id;
      await Messenger.sendResponseToActiveTabsFromPopupToContentScript({ for: 'webpage', id, response: bytes });

      await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
      window.close();
    } catch (error: any) {
      alert(error.message);
    } finally {
      setIsLoading(false);
    }
  };

  const onDenyClick = async () => {
    const id = args.id;
    await Messenger.sendResponseToActiveTabsFromPopupToContentScript({
      for: 'webpage',
      id,
      error: { code: 4001, message: 'User rejected the request.' },
    });
    await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
    window.close();
  };

  const renderParams = () => {
    try {
      const params = args.params;
      let payload = '';

      if (Array.isArray(params)) {
        try {
          payload = params[0];
          payload = Buffer.from(payload.replace('0x', ''), 'hex').toString('utf8');
        } catch (_) {
          payload = params.join('\n');
        }
      }

      return <pre className="lz-data action-data">{payload}</pre>;
    } catch (error: any) {
      return <p className="lz-alert">error: {error.message}</p>;
    }
  };

  return (
    <Screen
      title="Action required"
      showBackButton={false}
      bodyClassName="action-body"
      footer={
        isLoading ? (
          <span className="lz-muted action-loading">Loading...</span>
        ) : (
          <div className="lz-btn-pair">
            <WideButton onClick={() => onAllowClick()}>Allow</WideButton>
            <Button onClick={() => onDenyClick()}>Deny</Button>
          </div>
        )
      }
    >
      <h2 className="lz-subtitle">Signature request</h2>

      {args.from ? (
        <div className="action-origin">
          <Globe size={16} aria-hidden />
          <span className="action-origin-text">{args.from}</span>
        </div>
      ) : null}

      {renderParams()}
    </Screen>
  );
}
