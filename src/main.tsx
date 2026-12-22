import { installDialogs } from './lib/dialogs';
import { ErrorBoundary } from './components/ErrorBoundary';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './index.css';

const stopDialogs = installDialogs();
if (import.meta.hot) import.meta.hot.dispose(stopDialogs);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary><App /></ErrorBoundary>
  </StrictMode>,
);
