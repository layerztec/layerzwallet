import { ChevronLeft } from 'lucide-react';
import React from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Networks } from '@shared/types/networks';

import { getNetworkImageUrl } from '../../utils/network-assets';

interface ScreenSendHeaderProps {
  title: string;
  network: Networks;
  showBackButton?: boolean;
  onBackPress?: () => void;
}

const ScreenSendHeader: React.FC<ScreenSendHeaderProps> = ({ title, network, showBackButton = true, onBackPress }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const networkImage = getNetworkImageUrl(network);
  // A page opened straight on this address has nothing behind it: back leads home.
  const goBack = onBackPress ?? (() => (location.key === 'default' ? navigate('/') : navigate(-1)));

  return (
    <header className="lz-header">
      {showBackButton ? (
        <button type="button" className="lz-header-back" aria-label="Go back" data-testid="BackButton" onClick={goBack}>
          <ChevronLeft size={20} />
        </button>
      ) : null}
      {networkImage ? (
        <span className="lz-header-network" aria-hidden>
          <img src={networkImage} alt="" />
        </span>
      ) : null}
      <h1 className="lz-header-title">{title}</h1>
    </header>
  );
};

export default ScreenSendHeader;
