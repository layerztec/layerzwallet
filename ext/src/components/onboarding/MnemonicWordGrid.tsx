import React from 'react';

import './Onboarding.css';

type MnemonicWordGridProps = {
  words: string[];
  loading?: boolean;
};

/** The recovery phrase as numbered cells; twelve empty or spinning cells until the words are there. */
export const MnemonicWordGrid: React.FC<MnemonicWordGridProps> = ({ words, loading }) => {
  const slots = Array.from({ length: Math.max(12, words.length) }, (_, i) => words[i] ?? '');

  return (
    <div className="onboarding-mnemonic-grid">
      {slots.map((word, index) => (
        <div key={index} className="onboarding-word">
          <span className="onboarding-word__num">{index + 1}</span>
          {loading ? <span className="onboarding-spinner" /> : <span className="onboarding-word__text">{word}</span>}
        </div>
      ))}
    </div>
  );
};
