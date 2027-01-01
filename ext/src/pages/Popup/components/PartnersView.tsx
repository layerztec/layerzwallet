import React, { useContext, useState } from 'react';
import { ExternalLink, ChevronLeft, ChevronRight } from 'lucide-react';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { getPartnersList } from '@shared/models/partners-list';

import '../../../components/home/SectionContainer.css';
import '../../../components/home/HomeSections.css';

const PartnersView: React.FC = () => {
  const { network } = useContext(NetworkContext);
  const list = getPartnersList(network);
  const [currentPage, setCurrentPage] = useState(0);
  const partnersPerPage = 4;
  const totalPages = Math.ceil(list.length / partnersPerPage);

  const getCurrentPagePartners = () => {
    const start = currentPage * partnersPerPage;
    return list.slice(start, start + partnersPerPage);
  };

  if (list.length === 0) {
    return null;
  }

  return (
    <section className="home-section">
      <div className="home-partners">
        {getCurrentPagePartners().map((partner, index) => (
          <a key={index} className="home-partner" href={partner.url} target="_blank" rel="noopener noreferrer">
            <div className="home-partner-head">
              {partner.imgUrl ? <img alt={partner.name + ' logo'} src={partner.imgUrl} /> : null}
              <span className="home-partner-name">{partner.name}</span>
              <ExternalLink size={16} aria-hidden />
            </div>
            {partner.description ? <p className="home-partner-description">{partner.description}</p> : null}
          </a>
        ))}
      </div>
      {totalPages > 1 ? (
        <div className="home-partners-pager">
          <button type="button" aria-label="Previous partners" onClick={() => setCurrentPage((prev) => Math.max(0, prev - 1))} disabled={currentPage === 0}>
            <ChevronLeft size={20} />
          </button>
          <span>
            {currentPage + 1} / {totalPages}
          </span>
          <button type="button" aria-label="Next partners" onClick={() => setCurrentPage((prev) => Math.min(totalPages - 1, prev + 1))} disabled={currentPage === totalPages - 1}>
            <ChevronRight size={20} />
          </button>
        </div>
      ) : null}
    </section>
  );
};

export default PartnersView;
