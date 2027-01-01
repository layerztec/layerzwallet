import React from 'react';

import { DappPermissions, PermissionRequest } from '@shared/class/dapp-permissions';
import { LayerzStorage } from '../../../class/layerz-storage';
import { Messenger } from '../../../modules/messenger';
import { Screen } from '../../../components/Screen';
import { Button, WideButton } from '../DesignSystem';

import '../Action.css';

interface WalletRequestPermissionsArgs {
  params: any[];
  id: number;
  from: string;
}

/**
 * This screen and such are basically single purpose popups that are supposed to get some sort of response from the user
 * and post data back via a message (there's a content script on the other end that will fulfill the promise for a web3 provider)
 */
export function WalletRequestPermissions(args: WalletRequestPermissionsArgs) {
  const onAllowClick = async () => {
    try {
      const id = args.id;
      const from = args.from;

      const permissions: PermissionRequest[] = args.params;

      const dp = new DappPermissions(String(from), LayerzStorage);
      const response = await dp.addPermissions(permissions[0]);
      await Messenger.sendResponseToActiveTabsFromPopupToContentScript({ for: 'webpage', id, response });
    } catch (error: any) {
      alert(error.message);
    } finally {
      await new Promise((resolve) => setTimeout(resolve, 100)); // propagate
      window.close();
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

  return (
    <Screen
      title="Action required"
      showBackButton={false}
      bodyClassName="action-body"
      footer={
        <div className="lz-btn-pair">
          <WideButton onClick={() => onAllowClick()}>Allow</WideButton>
          <Button onClick={() => onDenyClick()}>Deny</Button>
        </div>
      }
    >
      <h2 className="lz-subtitle">Choose account</h2>

      <p className="lz-text">
        Dapp <b className="action-origin-inline">{args.from}</b> wants your permission for:
      </p>

      <pre className="lz-data action-data">{JSON.stringify(args.params, null, 2)}</pre>
    </Screen>
  );
}
