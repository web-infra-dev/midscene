import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRsbuild } from '@rsbuild/core';

const directory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../viewer',
);

export async function buildStoryViewerTemplate() {
  const output = await mkdtemp(path.join(tmpdir(), 'midscene-story-viewer-'));
  try {
    const builder = await createRsbuild({
      cwd: path.resolve(directory, '..'),
      rsbuildConfig: {
        mode: 'production',
        source: { entry: { viewer: path.join(directory, 'json-view.mjs') } },
        output: {
          cleanDistPath: false,
          distPath: { root: output, js: '', css: '' },
          filename: { js: 'viewer.js', css: 'viewer.css' },
          legalComments: 'inline',
        },
        performance: { chunkSplit: { strategy: 'all-in-one' } },
      },
    });
    await builder.build();
    const [template, js, css] = await Promise.all([
      readFile(path.join(directory, 'index.html'), 'utf8'),
      readFile(path.join(output, 'viewer.js'), 'utf8'),
      readFile(path.join(output, 'viewer.css'), 'utf8'),
    ]);
    if (template.split('<!-- STORY_JSON_VIEW -->').length !== 2) {
      throw new Error(
        'Roadbook template must have exactly one JSON viewer entry',
      );
    }
    return template.replace(
      '<!-- STORY_JSON_VIEW -->',
      () =>
        `<style>${css}</style><script>${js.replace(/<\/script/gi, '<\\/script')}</script>`,
    );
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}
