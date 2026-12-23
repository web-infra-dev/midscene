import { gzipSync } from 'node:zlib';
import { describe, expect, it } from '@rstest/core';
import { parseReportHtmlForReplayAsync } from '../src/utils/replay-report-html';

describe('parseReportHtmlForReplayAsync', () => {
  it('restores gzip-base64 dump scripts and deduplicated assetId inline screenshots', async () => {
    const dump = {
      sdkVersion: '1.0.0-test',
      groupName: 'playground-replay',
      modelBriefs: [],
      executions: [
        {
          id: 'exec-1',
          name: 'tap button',
          tasks: [
            {
              taskId: 't-1',
              type: 'Insight',
              subType: 'Locate',
              status: 'finished',
              uiContext: {
                screenshot: {
                  type: 'midscene_screenshot_ref',
                  id: 'obs-2',
                  assetId: 'canonical-frame-1',
                  capturedAt: 1000,
                  mimeType: 'image/webp',
                  storage: 'inline',
                },
                shotSize: { width: 100, height: 100 },
                shrunkShotToLogicalRatio: 1,
              },
            },
          ],
        },
      ],
    };

    const gzipDumpB64 = gzipSync(
      Buffer.from(JSON.stringify(dump), 'utf-8'),
    ).toString('base64');
    const html = [
      '<html><body>',
      '<script type="midscene-image" data-id="canonical-frame-1">data:image/webp;base64,QUFBQQ==</script>',
      `<script type="midscene_web_dump" data-group-id="g1" data-encoding="gzip-base64">${gzipDumpB64}</script>`,
      '</body></html>',
    ].join('\n');

    const restored = await parseReportHtmlForReplayAsync(html);
    expect(restored.groupName).toBe('playground-replay');
    const shot = restored.executions[0].tasks[0].uiContext?.screenshot as {
      base64: string;
    };
    expect(shot.base64).toBe('data:image/webp;base64,QUFBQQ==');
  });
});
