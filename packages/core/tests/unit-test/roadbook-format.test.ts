import { renderRoadbookHtml } from '@/roadbook/html';
import {
  type Roadbook,
  parseRoadbookHtml,
  roadbookSchema,
  validateRoadbookImages,
} from '@/roadbook/schema';
import { describe, expect, it } from '@rstest/core';

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA1sAAAAASUVORK5CYII=';
const roadbook = (): Roadbook => ({
  schemaVersion: 1,
  meta: {
    title: '录制工具生成的路书',
    createdAt: '2026-11-27T00:00:00Z',
    updatedAt: '2026-11-27T00:00:00Z',
  },
  task: { prompt: '等待页面稳定' },
  steps: [
    {
      id: 1,
      desc: '等待',
      action: { type: 'Sleep', param: { timeMs: 100 } },
      before: { screenshotRef: 'shot' },
      after: { screenshotRef: 'shot' },
    },
  ],
  screenshots: { shot: { width: 1, height: 1, dataUrl: png } },
});

describe('producer-independent roadbooks', () => {
  it('reports a missing viewer only when rendering with the placeholder', () => {
    expect(() => renderRoadbookHtml(roadbook())).toThrow(
      'Roadbook HTML template is unavailable',
    );
  });

  it('requires standalone step descriptions and rejects generated checks', () => {
    for (const desc of [undefined, '', '  ']) {
      const data = roadbook();
      Object.assign(data.steps[0], { desc });
      expect(() => roadbookSchema.parse(data)).toThrow();
    }
    const data = roadbook();
    Object.assign(data.steps[0].before, { check: 'obsolete' });
    expect(() => roadbookSchema.parse(data)).toThrow();
  });

  it('supports an explicitly provided template and safely embeds title and data', async () => {
    const data = roadbook();
    data.meta.title = '</script><script>bad()</script>';
    const template =
      '<title><!-- STORY_TITLE --></title><h1><!-- STORY_TITLE --></h1><!-- STORY_DATA -->';
    const html = renderRoadbookHtml(data, template);
    expect(html).not.toContain('<script>bad()');
    const parsed = parseRoadbookHtml(html);
    expect(parsed).toEqual(data);
    await validateRoadbookImages(parsed);
    expect(() => renderRoadbookHtml(data, '<html></html>')).toThrow('template');
  });

  it('rejects invalid metadata and mismatched image dimensions for any producer', async () => {
    const data = roadbook();
    expect(() =>
      roadbookSchema.parse({
        ...data,
        meta: { ...data.meta, updatedAt: '2026-11-26T00:00:00Z' },
      }),
    ).toThrow('updatedAt');
    data.screenshots.shot.width = 2;
    await expect(validateRoadbookImages(data)).rejects.toThrow('dimensions');
  });
});
