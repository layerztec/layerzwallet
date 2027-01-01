import React, { useContext, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import writeQR from '@paulmillr/qr';

import { Screen } from '../../components/Screen';
import { AskMnemonicContext } from '../../hooks/AskMnemonicContext';
import { Button, WideButton } from './DesignSystem';

import './SeedBackup.css';

const SeedBackup: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { askMnemonic } = useContext(AskMnemonicContext);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [mnemonic, setMnemonic] = useState<string>('');
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string>('');

  // The side panel stays open when the user turns to another page or window, and the phrase must not stay in view.
  useEffect(() => {
    const hide = () => {
      setMnemonic('');
      setQrCodeDataUrl('');
    };
    window.addEventListener('blur', hide);
    return () => window.removeEventListener('blur', hide);
  }, []);

  const generateQRCode = (text: string) => {
    const gifBytes = writeQR(text, 'gif', {
      scale: text.length > 43 ? 4 : 7,
    });
    const blob = new Blob([new Uint8Array(gifBytes)], { type: 'image/gif' });
    return URL.createObjectURL(blob);
  };

  const handleUnlockWallet = async () => {
    setIsLoading(true);
    setError('');

    try {
      // Use the existing askMnemonic function to get the decrypted mnemonic
      const decryptedMnemonic = await askMnemonic();
      if (!document.hasFocus()) return; // the user turned away while it was being decrypted
      setMnemonic(decryptedMnemonic);

      // Generate QR code for the mnemonic
      const qrDataUrl = generateQRCode(decryptedMnemonic);
      setQrCodeDataUrl(qrDataUrl);
    } catch (error: any) {
      console.error('Failed to unlock wallet:', error);
      setError('Failed to unlock wallet. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  // Settings is where this screen is opened from: step back to it, or open it when there is nothing behind.
  const handleBack = () => (location.key === 'default' ? navigate('/settings') : navigate(-1));

  return (
    <Screen
      title="Seed Backup"
      showBackButton={!isLoading}
      onBackPress={handleBack}
      footer={
        !mnemonic ? (
          <>
            <WideButton onClick={handleUnlockWallet} disabled={isLoading}>
              {isLoading ? 'Unlocking...' : 'View Seed Phrase'}
            </WideButton>
            <Button className="lz-btn--ghost" onClick={handleBack} disabled={isLoading}>
              Back
            </Button>
          </>
        ) : (
          <WideButton onClick={handleBack}>Back to Settings</WideButton>
        )
      }
    >
      <p className="lz-text">View your wallet's seed phrase for backup purposes</p>

      {!mnemonic ? (
        error && (
          <p className="lz-error" role="alert">
            {error}
          </p>
        )
      ) : (
        <>
          <p className="lz-warning">Write down these 12 words in a secure location. Anyone with access to this seed phrase can control your wallet.</p>

          <div className="lz-card seed-backup-phrase">{mnemonic}</div>

          {qrCodeDataUrl && (
            <div className="lz-qr">
              <img className="seed-backup-qr" src={qrCodeDataUrl} alt="Seed phrase QR code" />
            </div>
          )}
        </>
      )}
    </Screen>
  );
};

export default SeedBackup;
