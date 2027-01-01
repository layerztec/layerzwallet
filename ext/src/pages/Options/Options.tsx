import assert from 'assert';
import { Camera, Check } from 'lucide-react';
import React, { useContext, useEffect } from 'react';

import { NETWORK_BITCOIN } from '@shared/types/networks';
import { RadialGradientScreen } from '../../components/home/RadialGradientScreen';
import { ScanQrContext } from '../../hooks/ScanQrContext';
import { WideButton } from '../Popup/DesignSystem';
import './Options.css';

interface Props {
  title: string;
}

const Options: React.FC<Props> = ({ title }: Props) => {
  const { setCameraPermissionGranted, isCameraPermissionGranted } = useContext(ScanQrContext);

  useEffect(() => {
    isCameraPermissionGranted().then((value) => {
      if (value) {
        const button = document.getElementById('cameraPermissionsSection');
        if (button) {
          button.style.display = 'none';
        }
      }
    });
  }, [isCameraPermissionGranted]);

  useEffect(() => {
    let button = document.getElementById('requestPermissionButton');
    assert(button, 'Internal error: no requestPermissionButton button');

    button.onclick = () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        alert('getUserMedia not supported');
      }

      navigator.mediaDevices
        .getUserMedia({ audio: false, video: { width: 320, height: 240 } })
        .then((stream: any) => {
          console.log('camera permission acquisition success');
          setCameraPermissionGranted(); // setting a flag in storage
          const item1 = document.getElementById('cameraPermissionsSection');
          if (item1) {
            item1.style.display = 'none';
          }

          const item2 = document.getElementById('cameraPermissionGranted');
          if (item2) {
            item2.style.display = 'block';
          }

          for (const track of stream.getTracks()) track.stop(); // stopping video after acquiring permissions
        })
        .catch(() => {
          const item = document.getElementById('cameraPermissionDenied');
          if (item) {
            item.style.display = 'block';
          }
        });
    };
  }, [setCameraPermissionGranted]);

  return (
    <RadialGradientScreen network={NETWORK_BITCOIN}>
      <main className="lz-screen-body lz-screen-body--centered options-body">
        <h1 className="lz-title">{title}</h1>

        <div id="cameraPermissionsSection" className="lz-card options-section">
          <Camera className="options-icon" size={32} strokeWidth={1.5} aria-hidden />
          <p className="lz-text">To allow reading QR codes via built-in webcam please grant permissions:</p>
          <WideButton id="requestPermissionButton">Allow Camera access</WideButton>
        </div>

        <div id="cameraPermissionGranted" className="options-result">
          <div className="lz-result-icon">
            <Check size={32} aria-hidden />
          </div>
          <p className="lz-text lz-success">You are all set! It is safe to close this page</p>
        </div>

        <p id="cameraPermissionDenied" className="lz-alert options-result">
          Camera permission was denied. You will have to manually open browser's permissions settings and allow "Camera" for this extension.
        </p>
      </main>
    </RadialGradientScreen>
  );
};

export default Options;
