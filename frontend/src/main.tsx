import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { recoverPageLoad } from './utils/pageLoadRecovery';
import './index.css';

window.addEventListener('vite:preloadError', event => recoverPageLoad(event));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
