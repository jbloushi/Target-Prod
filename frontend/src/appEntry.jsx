// React platform bootstrap (every path except the "/" landing page; see index.jsx).
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import './ui/tokens.css';
import App from './App';

const rootElement = document.getElementById('root');
if (rootElement) rootElement.style.display = 'block';
window.__TARGET_APP_BOOTED__ = true;

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
