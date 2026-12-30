import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SkinShowcaseApp } from './SkinShowcaseApp';

const root = document.getElementById('root');
if (!root) throw new Error('Missing roadbook preview root');
createRoot(root).render(
  <StrictMode>
    <SkinShowcaseApp />
  </StrictMode>,
);
