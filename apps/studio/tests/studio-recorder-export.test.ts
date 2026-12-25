import { afterEach, describe, expect, it, rs } from '@rstest/core';
/** @rstest-environment jsdom */
import JSZip from 'jszip';
import {
  createStudioRecorderMarkdownZip,
  createStudioRecorderZip,
  generateStudioRecorderMarkdown,
  materializeStudioRecorderSessionScreenshots,
  saveStudioRecorderArchive,
  saveStudioRecorderFile,
} from '../src/renderer/recorder/export';
import type { StudioRecordingSession } from '../src/renderer/recorder/types';
import type { ElectronShellApi } from '../src/shared/electron-contract';

const createStudioRecorderMarkdownZipBase64 = (
  session: StudioRecordingSession,
) => createStudioRecorderMarkdownZip(session).generateAsync({ type: 'base64' });
const createStudioRecorderZipBase64 = async (
  sessions: StudioRecordingSession[],
) =>
  (await createStudioRecorderZip(sessions)).generateAsync({ type: 'base64' });

describe('studio recorder export', () => {
  afterEach(() => {
    rs.restoreAllMocks();
    document.body.innerHTML = '';
    (window as Window & { electronShell?: unknown }).electronShell = undefined;
  });

  it('materializes screenshot assets only in the export copy', async () => {
    const session: StudioRecordingSession = {
      id: 'session-assets',
      name: 'Asset-backed recording',
      status: 'completed',
      target: {
        platformId: 'web',
        label: 'Web',
        values: { url: 'https://example.com' },
      },
      events: [
        {
          type: 'click',
          platformId: 'web',
          actionType: 'Click',
          rawPayload: {},
          target: {
            platformId: 'web',
            label: 'Web',
            values: { url: 'https://example.com' },
          },
          pageInfo: { width: 1280, height: 720 },
          screenshotAsset: {
            id: 'screenshot-1',
            mimeType: 'image/png',
            bytes: 42,
          },
          timestamp: 1,
          hashId: 'click-asset-1',
        },
      ],
      createdAt: 1,
      updatedAt: 2,
    };
    const loadScreenshot = rs.fn(async () => 'data:image/png;base64,asset');

    const exportSession = await materializeStudioRecorderSessionScreenshots(
      session,
      loadScreenshot,
    );

    expect(loadScreenshot).toHaveBeenCalledWith('screenshot-1');
    expect(session.events[0].screenshotWithBox).toBeUndefined();
    expect(exportSession.events[0]).toMatchObject({
      screenshotWithBox: 'data:image/png;base64,asset',
    });
    expect(exportSession.events[0].screenshotAsset).toBeUndefined();
    const longSession = {
      ...session,
      events: Array.from({ length: 30 }, (_, i) => ({
        ...session.events[0],
        hashId: String(i),
        screenshotAsset: {
          ...session.events[0].screenshotAsset!,
          id: String(i),
        },
      })),
    };
    const copy = await materializeStudioRecorderSessionScreenshots(
      longSession,
      async (id) => `data:image/png;base64,${btoa(id)}`,
    );
    expect(copy.events.filter((event) => event.screenshotWithBox)).toHaveLength(
      30,
    );
    const archive = await JSZip.loadAsync(
      await createStudioRecorderMarkdownZipBase64(copy),
      { base64: true },
    );
    expect(
      await archive.file('screenshots/event-030-click.png')?.async('string'),
    ).toBe('29');
    const repeated = {
      ...copy,
      events: [
        ...copy.events.slice(0, 29),
        {
          ...copy.events[29],
          screenshotWithBox: copy.events[28].screenshotWithBox,
        },
      ],
      generatedCode: { markdown: '![last](./screenshots/event-030-click.png)' },
    };
    const repeatedZip = await JSZip.loadAsync(
      await createStudioRecorderMarkdownZipBase64(repeated),
      { base64: true },
    );
    expect(
      await repeatedZip
        .file('screenshots/event-030-click.png')
        ?.async('string'),
    ).toBe('28');
    for (const limit of [0, 1, 20]) {
      const sampled = await materializeStudioRecorderSessionScreenshots(
        longSession,
        async (id) => `data:image/png;base64,${btoa(id)}`,
        limit,
      );
      const images = sampled.events.filter((event) => event.screenshotWithBox);
      expect(images).toHaveLength(limit);
      if (limit) expect(images[0].hashId).toBe('0');
      if (limit > 1) expect(images.at(-1)?.hashId).toBe('29');
    }
    const batch = await JSZip.loadAsync(
      await createStudioRecorderZipBase64([
        copy,
        { ...copy, id: 'second', events: [copy.events[29]] },
      ]),
      { base64: true },
    );
    expect(
      await batch
        .file('markdown/session-1/screenshots/event-001-click.png')
        ?.async('string'),
    ).toBe('0');
    expect(
      await batch
        .file('markdown/session-2/screenshots/event-001-click.png')
        ?.async('string'),
    ).toBe('29');
  });

  it('keeps large archives binary instead of passing a base64 string through IPC', async () => {
    const click = rs
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const create = rs.fn(() => 'blob:large-recording');
    Object.defineProperty(window.URL, 'createObjectURL', {
      value: create,
      configurable: true,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      value: rs.fn(),
      configurable: true,
    });
    const zip = new JSZip();
    zip.file('recording.md', 'large recording');
    await saveStudioRecorderArchive(
      [
        {
          events: [{ screenshotAsset: { bytes: 128 * 1024 * 1024 } }],
        } as StudioRecordingSession,
      ],
      {
        title: 'Save',
        defaultFileName: 'recording.zip',
        create: async () => zip,
      },
    );
    expect(create).toHaveBeenCalledWith(expect.any(Blob));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('asks for a destination before reading a long recording and skips ZIP work when cancelled', async () => {
    const content = rs.fn(async () => 'zip');
    window.electronShell = {
      chooseFileSavePath: async () => null,
      writeFile: rs.fn(),
    } as unknown as ElectronShellApi;
    await saveStudioRecorderFile({
      title: 'Save',
      filters: [],
      defaultFileName: 'recording.zip',
      content,
      encoding: 'base64',
    });
    expect(content).not.toHaveBeenCalled();
  });

  it('falls back to browser download when generic file IPC is unavailable', async () => {
    const click = rs.fn();
    const writeFile = rs.fn();
    const originalCreateElement = document.createElement.bind(document);
    const createObjectURL = rs.fn(() => 'blob:studio-recorder-export');
    const revokeObjectURL = rs.fn();

    Object.defineProperty(window.URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURL,
    });
    rs.spyOn(document, 'createElement').mockImplementation((tagName) => {
      const element = originalCreateElement(tagName);
      if (String(tagName) === 'a') {
        Object.defineProperty(element, 'click', {
          configurable: true,
          value: click,
        });
      }
      return element;
    });

    (window as Window & { electronShell?: unknown }).electronShell = {
      chooseFileSavePath: rs.fn(async () => {
        throw new Error(
          "Error invoking remote method 'shell:choose-file-save-path': Error: No handler registered",
        );
      }),
      writeFile,
    } satisfies Partial<ElectronShellApi> as unknown as ElectronShellApi;

    await saveStudioRecorderFile({
      title: 'Export Recorder JSON',
      defaultFileName: 'recording.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      content: '{"events":[]}',
    });

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(click).toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('exports Markdown replay zip with screenshot files', async () => {
    const session: StudioRecordingSession = {
      id: 'session-1',
      name: 'Replay login',
      status: 'completed',
      target: {
        platformId: 'web',
        label: 'Web',
        values: { url: 'https://example.com' },
      },
      events: [
        {
          type: 'click',
          platformId: 'web',
          actionType: 'Click',
          rawPayload: {},
          target: {
            platformId: 'web',
            label: 'Web',
            values: { url: 'https://example.com' },
          },
          pageInfo: { width: 1280, height: 720 },
          semantic: {
            source: 'recorderAI',
            status: 'ready',
            elementDescription: 'Login button',
            confidence: 'high',
            fallbackFrom: {
              source: 'aiDescribe',
              status: 'failed',
              error: 'aiDescribe verification failed.',
              aiDescribe: {
                verifyPrompt: false,
                verifyPassed: false,
                centerDistance: 1.41,
                annotatedScreenshotPath:
                  '/tmp/recorder-ai-describe-screenshots/verify-failed-annotated.png',
              },
            },
          },
          screenshotWithBox:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ',
          timestamp: 1,
          hashId: 'click-1',
        },
      ],
      createdAt: 1,
      updatedAt: 2,
    };

    const zip = await JSZip.loadAsync(
      await createStudioRecorderMarkdownZipBase64(session),
      { base64: true },
    );
    const markdown = await zip.file('recording.md')?.async('string');
    const manifest = JSON.parse(
      (await zip.file('recording.manifest.json')?.async('string')) || '{}',
    );

    expect(markdown).toContain('# Replay login');
    expect(markdown).toContain('not AI-generated');
    expect(markdown).not.toContain('![');
    expect(markdown).not.toContain('./screenshots/');
    expect(manifest).toMatchObject({
      aiGenerated: false,
      markdownSource: 'local-fallback',
      descriptionSourceCounts: {
        recorderAI: 1,
      },
      events: [
        {
          hashId: 'click-1',
          type: 'click',
          semantic: {
            source: 'recorderAI',
            status: 'ready',
            confidence: 'high',
            fallbackFrom: {
              source: 'aiDescribe',
              status: 'failed',
              error: 'aiDescribe verification failed.',
              aiDescribe: {
                verifyPassed: false,
                centerDistance: 1.41,
                annotatedScreenshotPath:
                  '/tmp/recorder-ai-describe-screenshots/verify-failed-annotated.png',
              },
            },
          },
        },
      ],
    });
    expect(zip.file('screenshots/event-001-click.png')).toBeTruthy();
  });

  it('includes Markdown replay files with screenshots in export-all zip', async () => {
    const session: StudioRecordingSession = {
      id: 'session-1',
      name: 'Replay login',
      status: 'completed',
      target: {
        platformId: 'web',
        label: 'Web',
        values: { url: 'https://example.com' },
      },
      events: [
        {
          type: 'navigation',
          platformId: 'web',
          actionType: 'Navigate',
          rawPayload: {},
          target: {
            platformId: 'web',
            label: 'Web',
            values: { url: 'https://example.com' },
          },
          pageInfo: { width: 1280, height: 720 },
          screenshotAfter:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ',
          timestamp: 1,
          hashId: 'nav-1',
          url: 'https://example.com',
          semantic: {
            source: 'heuristic',
            status: 'ready',
            confidence: 'high',
          },
        },
      ],
      generatedCode: {
        markdown: '# Replay login\n\n## Steps\n1. Open page\n',
      },
      createdAt: 1,
      updatedAt: 2,
    };

    const zip = await JSZip.loadAsync(
      await createStudioRecorderZipBase64([session]),
      { base64: true },
    );
    const markdownFileName = 'markdown/replay-login-session-1.md';
    const markdown = await zip.file(markdownFileName)?.async('string');
    const manifest = JSON.parse(
      (await zip
        .file('markdown/replay-login-session-1.manifest.json')
        ?.async('string')) || '{}',
    );

    expect(markdown).toBe('# Replay login\n\n## Steps\n1. Open page\n');
    expect(manifest).toMatchObject({
      aiGenerated: true,
      markdownSource: 'ai',
      descriptionSourceCounts: {
        heuristic: 1,
      },
      events: [
        {
          hashId: 'nav-1',
          type: 'navigation',
          semantic: {
            source: 'heuristic',
            status: 'ready',
            confidence: 'high',
          },
        },
      ],
    });
    expect(
      zip.file('markdown/screenshots/event-001-navigation.png'),
    ).toBeTruthy();
  });

  it('escapes Markdown table cell content in recording summaries', () => {
    const markdown = generateStudioRecorderMarkdown([
      {
        id: 'session-1',
        name: 'Replay login',
        status: 'completed',
        target: {
          platformId: 'web',
          label: 'Web',
          values: { url: 'https://example.com' },
        },
        events: [
          {
            type: 'click',
            platformId: 'web',
            actionType: 'Click',
            rawPayload: {},
            target: {
              platformId: 'web',
              label: 'Web',
              values: { url: 'https://example.com' },
            },
            pageInfo: { width: 1280, height: 720 },
            semantic: {
              source: 'aiDescribe',
              status: 'ready',
              elementDescription: 'Path C:\\temp | confirm\nnext step',
            },
            timestamp: 1,
            hashId: 'click-1',
          },
        ],
        createdAt: 1,
        updatedAt: 2,
      },
    ]);

    expect(markdown).toContain(
      '| 1 | click | Path C:\\\\temp \\| confirm<br>next step |',
    );
  });
});
