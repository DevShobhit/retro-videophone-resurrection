import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createBrowserRuntime } from './app/browser';
import './index.css';

const root = document.getElementById('root');
if (root === null) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <App createRuntime={() => createBrowserRuntime(import.meta.env)} />
  </StrictMode>,
);
