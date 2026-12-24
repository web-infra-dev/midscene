import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '@/agent';
import { prepareRawScreenshot } from '@/agent/screenshot-preparation';
import { generateImageScriptTag } from '@/dump/html-utils';
import { ReportImageStore } from '@/dump/screenshot-store';
import { ScreenshotItem } from '@/screenshot-item';
import { TaskRunner } from '@/task-runner';
import getSharp from '@midscene/shared/img/get-sharp';
import { afterEach, expect, it, rs } from '@rstest/core';

async function fixture(changed = false) {
  const sharp = await getSharp();
  const data = Buffer.alloc(160 * 160 * 3);
  for (let i = 0; i < data.length; i++)
    data[i] = (i * 73 + (i >> 8) * 23) % 256;
  if (changed) {
    for (let y = 0; y < 16; y++) data.fill(0, y * 480, y * 480 + 48);
  }
  const png = await sharp(data, {
    raw: { width: 160, height: 160, channels: 3 },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}
afterEach(() => {
  rs.unstubAllEnvs();
  rs.restoreAllMocks();
});

it.each(['off', 'single', 'delta'])(
  'keeps live model bytes independent of %s report compression',
  async (mode) => {
    const raw = await fixture();
    rs.stubEnv('MIDSCENE_REPORT_IMAGE_COMPRESSION', mode);
    rs.stubEnv('MIDSCENE_REPORT_IMAGE_QUALITY', '25');
    const device = {
      interfaceType: 'test',
      size: async () => ({ width: 160, height: 160 }),
      screenshotBase64: async () => raw,
      actionSpace: () => [],
    };
    const baseline = new Agent(device, {
      generateReport: false,
      screenshotShrinkFactor: 2,
    });
    const agent = new Agent(device, {
      generateReport: true,
      outputFormat: 'single-html',
      screenshotShrinkFactor: 2,
    });
    try {
      const expected = await baseline.getUIContext();
      const actual = await agent.getUIContext();
      expect(actual.shotSize).toEqual({ width: 80, height: 80 });
      expect(actual.screenshot.base64 === expected.screenshot.base64).toBe(
        true,
      );
    } finally {
      await agent.destroy();
      await baseline.destroy();
    }
  },
);

it('keeps a cached planning frame intact after the report has released it and evicted its references', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'model-report-isolation-'));
  try {
    const reportPath = join(dir, 'report.html');
    rs.stubEnv('MIDSCENE_REPORT_IMAGE_COMPRESSION', 'delta');
    const encodings: (string | undefined)[] = [];
    const store = new ReportImageStore({
      mode: 'inline',
      reportPath,
      writeInlineImage: async (id, data, encoding) => {
        encodings.push(encoding);
        await appendFile(
          reportPath,
          generateImageScriptTag(id, data, encoding),
        );
      },
    });
    const key = await prepareRawScreenshot(await fixture());
    await store.persist(ScreenshotItem.create(key.base64, 99));
    const prepared = await prepareRawScreenshot(await fixture(true));
    let persisted: ScreenshotItem | undefined;
    const getContext = rs.fn(async () => ({
      screenshot: ScreenshotItem.create(prepared.base64, 100),
      shotSize: prepared.shotSize,
      shrunkShotToLogicalRatio: 1,
    }));
    const inputs: string[] = [];
    rs.spyOn(Date, 'now').mockReturnValue(100);
    const runner = new TaskRunner('reuse', getContext, {
      tasks: [0, 1].map(() => ({
        type: 'Planning' as const,
        executor: async ({ uiContext }) => {
          inputs.push(
            await ScreenshotItem.loadBase64Async(uiContext!.screenshot),
          );
          return { output: undefined };
        },
      })),
      onTaskEvent: async ({ task, kind }) => {
        if (kind === 'finish' && inputs.length === 1) {
          const item = task.uiContext!.screenshot;
          await store.persist(item);
          persisted = item;
          store.clearEncoder();
        }
      },
    });
    await runner.flush();
    expect(encodings).toEqual([undefined, 'delta']);
    expect(persisted?.hasBase64()).toBe(false);
    expect(persisted?.capturedAt).toBe(100);
    // One planning frame and one final after-calling snapshot.
    expect(getContext).toHaveBeenCalledTimes(2);
    expect(inputs.map((input) => input === prepared.base64)).toEqual([
      true,
      true,
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('releases cached executionContext on task failure and after TTL expiry', async () => {
  const prepared = await prepareRawScreenshot(await fixture());
  const getContext = rs.fn(async () => ({
    screenshot: ScreenshotItem.create(prepared.base64, 100),
    shotSize: prepared.shotSize,
    shrunkShotToLogicalRatio: 1,
  }));

  // 1. Failing task clears the one-frame cache immediately even within TTL
  const runner = new TaskRunner('evict-on-error-and-ttl', getContext, {
    tasks: [
      {
        type: 'Planning' as const,
        executor: async () => {
          throw new Error('boom');
        },
      },
    ],
  });
  await expect(runner.flush()).rejects.toThrow('boom');
  expect((runner as any).lastUiContext).toBeUndefined();

  // 2. Completed flush auto-evicts the trailing after-calling frame once TTL elapses
  await runner.appendAndFlush(
    {
      type: 'Planning' as const,
      executor: async () => ({ output: 'ok' }),
    },
    { allowWhenError: true },
  );
  expect((runner as any).lastUiContext).toBeDefined();
  await new Promise((resolve) => setTimeout(resolve, 340));
  expect((runner as any).lastUiContext).toBeUndefined();
});
