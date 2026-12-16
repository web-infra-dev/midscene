import { ROADBOOK_HTML_TEMPLATE } from './html-template';
import { type Roadbook, roadbookSchema } from './schema';

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

export function getRoadbookHtmlTemplate(): string {
  if (ROADBOOK_HTML_TEMPLATE === 'REPLACE_ME_WITH_ROADBOOK_HTML') {
    throw new Error(
      'Roadbook HTML template is unavailable; build @midscene/roadbook or run pnpm --filter @midscene/core sync-roadbook-template',
    );
  }
  return ROADBOOK_HTML_TEMPLATE;
}

export function renderRoadbookHtml(
  story: Roadbook,
  htmlTemplate = getRoadbookHtmlTemplate(),
): string {
  roadbookSchema.parse(story);
  if (
    htmlTemplate.split('<!-- STORY_DATA -->').length !== 2 ||
    htmlTemplate.split('<!-- STORY_TITLE -->').length !== 3
  ) {
    throw new Error('Invalid roadbook HTML template');
  }
  return htmlTemplate
    .replaceAll('<!-- STORY_TITLE -->', () => escapeHtml(story.meta.title))
    .replace(
      '<!-- STORY_DATA -->',
      () =>
        `<script id="story-data" type="application/json">${JSON.stringify(story).replace(/</g, '\\u003c')}</script>`,
    );
}
