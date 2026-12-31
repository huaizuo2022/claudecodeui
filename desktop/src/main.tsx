import '@fontsource-variable/inter/opsz.css';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import '@desktop/styles/kettu.css';
import '@desktop/styles/plan.css';

import React from 'react';
import ReactDOM from 'react-dom/client';

import { App } from '@desktop/App';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
