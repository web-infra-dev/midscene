import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRoadbookHtml } from '../../../scripts/roadbook-template-utils.mjs';
import { buildStoryViewerTemplate } from './build-story-viewer.mjs';

test('builds a standalone viewer with JSON and screenshot preview', async () => {
  const html = validateRoadbookHtml(await buildStoryViewerTemplate());
  assert.match(html, /id="json-tab"/);
  assert.match(html, /id="image-preview"/);
});
