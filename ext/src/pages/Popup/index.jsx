import React from 'react';
import { createRoot } from 'react-dom/client';

// The kit goes first: the styles of screens and components come after it and override it.
import '../../components/ui.css';
import { connectWalletPage } from '../../modules/wallet-pages';
import Popup from './Popup';
import './index.css';

// The toolbar popup has no size of its own: Chrome takes it from the document (see index.css).
if (chrome.extension?.getViews?.({ type: 'popup' }).includes(window)) {
  document.documentElement.classList.add('lz-toolbar-popup');
}

connectWalletPage();

const container = document.getElementById('app-container');
const root = createRoot(container); // createRoot(container!) if you use TypeScript
root.render(<Popup />);
