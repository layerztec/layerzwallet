import React, { useCallback, useContext, useMemo } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useNftDiscovery } from '@shared/hooks/useNftDiscovery';
import { getTokenIconColor } from '@shared/models/token-list';
import { NftInfo } from '@shared/types/token-info';

import NftImage from '../../components/NftImage';
import { Screen } from '../../components/Screen';
import { BackgroundCaller } from '../../modules/background-caller';
import { LayerzStorage } from '../../class/layerz-storage';

import './NftGallery.css';

function keyForNft(nft: NftInfo) {
  return `${nft.contractAddress}:${nft.tokenId}`;
}

function buildNftParam(nft: NftInfo) {
  return encodeURIComponent(JSON.stringify(nft));
}

/** The name the NFT's own screen shows. */
function titleForNft(nft: NftInfo) {
  if (nft.name) return nft.name;
  const base = nft.collectionName || 'NFT';
  return nft.tokenId ? `${base}-#${nft.tokenId}` : base;
}

const NftTile: React.FC<{ nft: NftInfo; onPress: (nft: NftInfo) => void }> = ({ nft, onPress }) => {
  const iconColor = getTokenIconColor(nft?.name);
  const fallbackText = nft?.name?.charAt(0) || '?';

  return (
    <button type="button" className="nft-gallery-tile" onClick={() => onPress(nft)} aria-label="Open NFT" title="Open NFT">
      <div className="nft-gallery-tile-image" style={{ backgroundColor: iconColor }}>
        <NftImage src={nft.image} backgroundColor={iconColor} fallbackText={fallbackText} />
      </div>
      <div className="nft-gallery-tile-title">{titleForNft(nft)}</div>
    </button>
  );
};

const NftGallery: React.FC = () => {
  const navigate = useNavigate();
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { nftList, isLoading, error } = useNftDiscovery(network, accountNumber, BackgroundCaller, LayerzStorage);

  const data = useMemo(() => nftList ?? [], [nftList]);

  const handleOpenNft = useCallback(
    (nft: NftInfo) => {
      navigate(`/Nft?nft=${buildNftParam(nft)}`);
    },
    [navigate]
  );

  return (
    <Screen title="NFT Gallery">
      {error ? (
        <p className="lz-empty lz-error">Error: {error.message}</p>
      ) : isLoading && data.length === 0 ? (
        <p className="lz-empty">Loading…</p>
      ) : data.length === 0 ? (
        <p className="lz-empty">No NFTs</p>
      ) : (
        <div className="nft-gallery-grid">
          {data.map((nft) => (
            <NftTile key={keyForNft(nft)} nft={nft} onPress={handleOpenNft} />
          ))}
        </div>
      )}
    </Screen>
  );
};

export default NftGallery;
