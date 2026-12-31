import React from 'react';

import './SectionContainer.css';

type SectionContainerProps = {
  title?: string;
  children: React.ReactNode;
  className?: string;
};

export const SectionContainer: React.FC<SectionContainerProps> = ({ title, children, className }) => (
  <section className={['home-section', className].filter(Boolean).join(' ')}>
    {title ? (
      <div className="home-section-header">
        <h2 className="home-section-title">{title}</h2>
      </div>
    ) : null}
    <div className="home-section-card">{children}</div>
  </section>
);
