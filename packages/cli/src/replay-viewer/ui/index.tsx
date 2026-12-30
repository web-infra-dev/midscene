import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReplayViewerData } from '../types';
import { RoadbookApp } from './RoadbookApp';

const icon = document.getElementById('replay-viewer-icon');
if (icon instanceof HTMLLinkElement) {
  icon.href = 'https://midscenejs.com/favicon.png';
}

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing replay viewer root element');
}

try {
  const embedded = document.getElementById('replay-viewer-data');
  if (!embedded?.textContent) {
    throw new Error('Missing embedded replay book data');
  }
  const data = JSON.parse(embedded.textContent) as ReplayViewerData;
  if (!data || !Array.isArray(data.steps)) {
    throw new Error('Invalid embedded replay book data');
  }
  document.title = `${data.title} · Midscene Replay`;
  createRoot(root).render(
    <StrictMode>
      <RoadbookApp doc={data} />
    </StrictMode>,
  );
} catch (error) {
  root.setAttribute('role', 'alert');
  root.className = 'pb-error';
  root.textContent = `Unable to open ReplayBook viewer: ${error instanceof Error ? error.message : String(error)}`;
}
