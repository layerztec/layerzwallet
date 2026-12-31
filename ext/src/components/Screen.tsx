import React, { useContext } from 'react';

import { NetworkContext } from '@shared/hooks/NetworkContext';
import { Networks } from '@shared/types/networks';

import { RadialGradientScreen } from './home/RadialGradientScreen';
import ScreenSendHeader from './navigation/ScreenSendHeader';

type ScreenProps = {
  title: string;
  /** Colours the screen and marks the header. The selected network when left out. */
  network?: Networks;
  showBackButton?: boolean;
  onBackPress?: () => void;
  /** Stays at the bottom of the window, under the scrolling body: the screen's main button. */
  footer?: React.ReactNode;
  bodyClassName?: string;
  children: React.ReactNode;
};

/** A screen under Home: header, a body that scrolls when it is taller than the window, and a footer that does not. */
export const Screen: React.FC<ScreenProps> = ({ title, network, showBackButton, onBackPress, footer, bodyClassName, children }) => {
  const { network: selectedNetwork } = useContext(NetworkContext);
  const screenNetwork = network ?? selectedNetwork;

  return (
    <RadialGradientScreen network={screenNetwork}>
      <ScreenSendHeader title={title} network={screenNetwork} showBackButton={showBackButton} onBackPress={onBackPress} />
      <div className={['lz-screen-body', bodyClassName].filter(Boolean).join(' ')}>{children}</div>
      {footer ? <div className="lz-screen-footer">{footer}</div> : null}
    </RadialGradientScreen>
  );
};
