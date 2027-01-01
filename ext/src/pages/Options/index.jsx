import React from 'react';
import { createRoot } from 'react-dom/client';

// The kit goes first: the styles of screens and components come after it and override it.
import '../../components/ui.css';
import Options from './Options';
import './index.css';

const container = document.getElementById('app-container');
const root = createRoot(container); // createRoot(container!) if you use TypeScript
root.render(<Options title={'LZW Settings'} />);
