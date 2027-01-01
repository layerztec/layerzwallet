import { frontalCamera, QRCanvas } from '@paulmillr/qr/dom.js';
import assert from 'assert';
import React, { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { LayerzStorage } from '../class/layerz-storage';
import { WideButton } from '../pages/Popup/DesignSystem';

import './overlays.css';

interface IScanQrContext {
  scanQr: () => Promise<string>;
  isCameraPermissionGranted: () => Promise<boolean>;
  setCameraPermissionGranted: () => Promise<void>;
}

const STORAGE_KEY_CAMERA_PERMISSION_GRANTED = 'STORAGE_KEY_CAMERA_PERMISSION_GRANTED';

const isCameraPermissionGranted = async (): Promise<boolean> => {
  try {
    const result = await LayerzStorage.getItem(STORAGE_KEY_CAMERA_PERMISSION_GRANTED);
    return !!result;
  } catch (_) {}

  return false;
};

const setCameraPermissionGranted = async (): Promise<void> => {
  await LayerzStorage.setItem(STORAGE_KEY_CAMERA_PERMISSION_GRANTED, 'true');
};

const setCameraPermissionRemoved = async (): Promise<void> => {
  await LayerzStorage.setItem(STORAGE_KEY_CAMERA_PERMISSION_GRANTED, '');
};

let camera: Awaited<ReturnType<typeof frontalCamera>>;
let loopStarted = false;
let scanId = 0;
let canvasQr: QRCanvas;
const fps = 20;

export const ScanQrContext = createContext<IScanQrContext>({
  scanQr: (): Promise<string> => Promise.reject('scanQr: this should never happen'),
  isCameraPermissionGranted,
  setCameraPermissionGranted,
});

type ResolverFunction = (resolveValue: string) => void;

/**
 * This provider provides an async function `scanQr()` that shows Dialog, displays camera feed, and scans for QR. The promise is
 * resolved to a string with QR code content. Also exposed helper functions `setCameraPermissionGranted`, `isCameraPermissionGranted`
 */
export const ScanQrContextProvider: React.FC<{ children: ReactNode }> = (props) => {
  const [isScanningQr, setIsScanningQr] = useState<boolean>(false);
  const [resolverFunc, setResolverFunc] = useState<ResolverFunction>(() => () => {});
  const [shouldStartScanning, setShouldStartScanning] = useState(false);
  const [error, setError] = useState<string>('');

  const _startReadingFromCamera = async (id: number) => {
    const player = document.querySelector('video');
    const overlay = document.querySelector('#overlay') as HTMLCanvasElement;
    assert(overlay, 'Internal error: overlay is null');
    assert(player, 'Internal error: video is null');

    const started = await frontalCamera(player);
    if (id !== scanId) {
      // cancelled while the camera was starting
      started.stop();
      return;
    }
    camera = started;
    canvasQr = new QRCanvas(
      {
        overlay,
        resultQR: undefined,
      },
      { cropToSquare: false }
    );

    loopStarted = true;
    await new Promise((resolve) => setTimeout(resolve, 1000)); // propagate camera initialization
    setTimeout(readFrameIterator, 1000 / fps);
  };

  // we need this fuckery because we cant start reading from camera in scanQr: resolverFunc state is not updated in
  // react internals; maybe theres a better way to do this
  useEffect(() => {
    if (shouldStartScanning) {
      const id = ++scanId;
      _startReadingFromCamera(id).catch(async (reason) => {
        if (id !== scanId) return; // cancelled meanwhile
        if (String(reason).startsWith('NotAllowed')) {
          // most likely, camera permission was granted only once, or plain revoked.
          // lets open Options page again where user can try to obtain permissions
          await setCameraPermissionRemoved();
          await chrome.runtime.openOptionsPage();
          setIsScanningQr(false);
          resolverFunc('');
        } else {
          setError(String(reason));
        }
      });
    }
    //  if i add `_startReadingFromCamera` to deps i get multiple runs of _startReadingFromCamera() which makes camera work weird
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldStartScanning, resolverFunc]);

  /**
   * function that is exposed outside and requested by user
   */
  const scanQr = async (): Promise<string> => {
    if (!(await isCameraPermissionGranted())) {
      // since its impossible to ask for camera permissions from within the popup,
      // we have to do it from an actual browser tab for some reason, thus, opening Options page where its implemented
      await chrome.runtime.openOptionsPage();
      return '';
    }

    setError('');
    setIsScanningQr(true);

    return new Promise((resolve) => {
      // saving reference to a resolver so we can trigger it later (when we scanned qr)
      setResolverFunc(() => resolve);
      setShouldStartScanning(true); // to trigger useEffect
    });
  };

  const readFrameIterator = () => {
    if (!camera) return;

    const res = camera.readFrame(canvasQr, true);
    if (res !== undefined) {
      loopStarted = false;
      setTimeout(() => {
        // timeout only so that green scanned QR code stays on screen for a while for user to notice
        setIsScanningQr(false);
        resolverFunc(res);
        canvasQr?.clear();
        camera?.stop();
        // TODO: once we start supporting animated QR codes we will have to place reading them here (instead if
        //  immediately exiting loop and resolving promise)
      }, 500);
    } else {
      if (loopStarted) {
        setTimeout(readFrameIterator, 1000 / fps);
      }
    }
  };

  const onCancelClick = async () => {
    scanId++;
    loopStarted = false;
    camera?.stop();

    setIsScanningQr(false);
    resolverFunc('');
  };

  const renderCameraFeed = () => {
    return (
      <div className={isScanningQr ? 'overlay-scan overlay-scan--open' : 'overlay-scan'} role="dialog" aria-modal="true" aria-labelledby="overlay-scan-title">
        <div className="lz-screen-column">
          <div className="lz-screen-body lz-screen-body--centered overlay-scan-body">
            <p className="lz-text" id="overlay-scan-title">
              Place QR code in front of your webcam
            </p>

            <div id="results-container" className="overlay-scan-frame">
              <video id="qr-video" className="overlay-scan-video"></video>
              <canvas id="overlay" className="overlay-scan-canvas"></canvas>
            </div>

            {error ? (
              <p className="lz-error overlay-scan-error" role="alert">
                Error: {error}
              </p>
            ) : null}
          </div>

          <div className="lz-screen-footer">
            <WideButton onClick={onCancelClick}>Cancel</WideButton>
          </div>
        </div>
      </div>
    );
  };

  return (
    <ScanQrContext.Provider value={{ scanQr, setCameraPermissionGranted, isCameraPermissionGranted }}>
      {props.children}
      {renderCameraFeed()}
    </ScanQrContext.Provider>
  );
};

export function useScanQR() {
  const { scanQr } = useContext(ScanQrContext);
  return scanQr;
}
