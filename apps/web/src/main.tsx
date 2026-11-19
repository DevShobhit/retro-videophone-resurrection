import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createBrowserRuntime } from './app/browser';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
const runtime = createBrowserRuntime(import.meta.env);
createRoot(root).render(
  <StrictMode>
    <App runtime={runtime} />
  </StrictMode>,
);
