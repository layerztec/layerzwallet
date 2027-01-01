import React, { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useState, forwardRef } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useNftDiscovery } from '@shared/hooks/useNftDiscovery';
import { getTokenIconColor } from '@shared/models/token-list';
import { NftInfo } from '@shared/types/token-info';

import NftImage from '../../../components/NftImage';
import { BackgroundCaller } from '../../../modules/background-caller';
import { LayerzStorage } from '../../../class/layerz-storage';
import { SectionContainer } from '../../../components/home/SectionContainer';
import '../../../components/home/HomeSections.css';

const MAX_PREVIEW_ITEMS = 4;

function buildNftParam(nft: NftInfo) {
  return encodeURIComponent(JSON.stringify(nft));
}

const NftPreviewItem: React.FC<{
  nft: NftInfo;
  onPress: (nft: NftInfo) => void;
}> = ({ nft, onPress }) => {
  const iconColor = getTokenIconColor(nft?.name);
  const fallbackText = nft?.name?.charAt(0) || '?';

  return (
    <button type="button" className="home-nft-preview-item" onClick={() => onPress(nft)} title={nft?.name ? `NFT ${nft.name}` : 'NFT'} aria-label={nft?.name ? `NFT ${nft.name}` : 'NFT'}>
      <div className="home-nft-preview-image-wrap" style={{ backgroundColor: iconColor }}>
        <NftImage src={nft.image} backgroundColor={iconColor} fallbackText={fallbackText} />
      </div>
    </button>
  );
};

const NftsView = forwardRef<{ refresh: () => void }, { onViewGalleryPress?: () => void }>(({ onViewGalleryPress }, ref) => {
  const navigate = useNavigate();
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { nftList, error, mutate } = useNftDiscovery(network, accountNumber, BackgroundCaller, LayerzStorage);
  const [show, setShow] = useState(false);

  const data = useMemo(() => nftList ?? [], [nftList]);

  const handleViewGalleryPress = useCallback(() => {
    if (onViewGalleryPress) return onViewGalleryPress();
    navigate('/NftGallery');
  }, [navigate, onViewGalleryPress]);

  const handleNftPress = useCallback(
    (nft: NftInfo) => {
      navigate(`/Nft?nft=${buildNftParam(nft)}`);
    },
    [navigate]
  );

  useEffect(() => {
    if (data.length > 0) setShow(true);
  }, [data.length]);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutate();
    },
  }));

  if (error) {
    return (
      <SectionContainer title="NFTs">
        <p className="home-section-error">Error: {error.message}</p>
      </SectionContainer>
    );
  }

  if (data.length === 0) {
    return null;
  }

  const previewNfts = data.slice(0, MAX_PREVIEW_ITEMS);
  const hasMoreThanPreview = data.length > MAX_PREVIEW_ITEMS;

  return (
    <SectionContainer title="NFTs" className={!show ? 'home-section-hidden' : undefined}>
      <div className="home-nfts-preview-row">
        {previewNfts.map((nft) => (
          <NftPreviewItem key={`${nft.contractAddress}:${nft.tokenId}`} nft={nft} onPress={handleNftPress} />
        ))}
      </div>

      {hasMoreThanPreview ? (
        <button type="button" className="home-nfts-view-gallery" onClick={handleViewGalleryPress} data-testid="view-gallery-button">
          View Gallery
        </button>
      ) : null}
    </SectionContainer>
  );
});

NftsView.displayName = 'NftsView';

export default NftsView;
