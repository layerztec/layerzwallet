import React from 'react';

import { getNetworkPrimaryColor } from '@shared/constants/Colors';
import { Networks } from '@shared/types/networks';

type RadialGradientScreenProps = {
  network: Networks;
  children: React.ReactNode;
  /** Goes on the content column. */
  className?: string;
};

/** The network's colour fading to black over the whole window, with the content in a centred column. */
export const RadialGradientScreen: React.FC<RadialGradientScreenProps> = ({ network, children, className }) => {
  const primaryColor = getNetworkPrimaryColor(network);

  return (
    <div className="lz-screen" style={{ backgroundImage: `radial-gradient(110% 77% at 50% -21%, ${primaryColor} 0%, #000000 72%)` }}>
      <div className={['lz-screen-column', className].filter(Boolean).join(' ')}>{children}</div>
    </div>
  );
};
