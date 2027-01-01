import React, { useMemo, useState } from 'react';
import { ExternalLink, Copy } from 'lucide-react';
import { useLocation } from 'react-router';

import { getTokenIconColor } from '@shared/models/token-list';
import { NftInfo } from '@shared/types/token-info';

import NftImage from '../../components/NftImage';
import { Screen } from '../../components/Screen';
import { WideButton } from './DesignSystem';

import './Nft.css';

function truncateMiddle(value: string, head = 6, tail = 4) {
  if (!value) return value;
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function parseNftParam(nftParam: string | null): NftInfo | null {
  if (!nftParam) return null;
  try {
    return JSON.parse(decodeURIComponent(nftParam)) as NftInfo;
  } catch (_) {
    return null;
  }
}

function buildExplorerUrl(nft: NftInfo): string {
  // Matches mobile behavior for stacks NFTs
  return `https://gamma.io/collections/${nft.contractAddress}/${nft.tokenId}`;
}

const Nft: React.FC = () => {
  const location = useLocation();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const nft = useMemo(() => parseNftParam(params.get('nft')), [params]);

  const title = useMemo(() => {
    if (!nft) return '';
    if (nft.name) return nft.name;
    const base = nft.collectionName || 'NFT';
    return nft.tokenId ? `${base}-#${nft.tokenId}` : base;
  }, [nft]);

  const description = useMemo(() => (nft as NftInfo | null)?.description ?? '', [nft]);
  const iconColor = useMemo(() => getTokenIconColor(nft?.name), [nft?.name]);

  const handleCopy = async (text?: string, key?: string) => {
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopiedKey(key ?? text);
    setTimeout(() => setCopiedKey(null), 1200);
  };

  const handleOpenInExplorer = () => {
    if (!nft) return;
    const url = buildExplorerUrl(nft);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  if (!nft) {
    return (
      <Screen title="NFT">
        <p className="lz-empty">NFT not found</p>
      </Screen>
    );
  }

  return (
    <Screen
      title={title}
      footer={
        <WideButton onClick={handleOpenInExplorer}>
          <ExternalLink size={18} />
          View on explorer
        </WideButton>
      }
    >
      <div className="nft-detail-image" style={{ backgroundColor: iconColor }}>
        <NftImage src={nft.image} backgroundColor={iconColor} fallbackText={nft?.name?.charAt(0) || '?'} />
      </div>

      <h2 className="nft-detail-title">{title}</h2>
      {nft.collectionName && nft.collectionName !== title ? <p className="nft-detail-collection">{nft.collectionName}</p> : null}
      {description ? <p className="nft-detail-description">{description}</p> : null}

      <div className="lz-card nft-detail-meta">
        <div className="lz-row nft-detail-row">
          <span className="lz-row-label">Contract</span>
          <span className="lz-row-value nft-detail-value">
            <button
              type="button"
              className={copiedKey === 'contract' ? 'nft-detail-copy nft-detail-copy--done' : 'nft-detail-copy'}
              onClick={() => handleCopy(nft.contractAddress, 'contract')}
              aria-label="Copy contract address"
              title="Copy contract address"
            >
              <Copy size={16} />
            </button>
            <span className="lz-mono nft-detail-value-text">{truncateMiddle(nft.contractAddress.split('.')[0], 5, 4)}</span>
          </span>
        </div>

        <div className="lz-row nft-detail-row">
          <span className="lz-row-label">Token ID</span>
          <span className="lz-row-value nft-detail-value">
            <button
              type="button"
              className={copiedKey === 'tokenId' ? 'nft-detail-copy nft-detail-copy--done' : 'nft-detail-copy'}
              onClick={() => handleCopy(nft.tokenId, 'tokenId')}
              aria-label="Copy token id"
              title="Copy token id"
            >
              <Copy size={16} />
            </button>
            <span className="lz-mono nft-detail-value-text">{nft.tokenId}</span>
          </span>
        </div>
      </div>
    </Screen>
  );
};

export default Nft;
