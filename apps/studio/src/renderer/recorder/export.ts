import {
  createMidsceneRecorderMarkdownScreenshotAssets,
  getMidsceneRecorderEventDescription,
  getMidsceneRecorderSemantic,
  sanitizeMidsceneRecorderFileName,
} from '@midscene/shared/recorder';
import type {
  ElectronShellApi,
  SaveFileFilter,
} from '@shared/electron-contract';
import JSZip from 'jszip';
import type { StudioRecordedEvent, StudioRecordingSession } from './types';

export async function materializeStudioRecorderSessionScreenshots(
  session: StudioRecordingSession,
  loadScreenshot: (assetId: string) => Promise<string | null>,
  maxScreenshots = session.events.length,
): Promise<StudioRecordingSession> {
  const events = [...session.events];
  const available = events.flatMap((event, index) =>
    event.screenshotAsset ? [index] : [],
  );
  const count = Math.min(
    available.length,
    Math.max(0, Math.floor(maxScreenshots)),
  );
  // Sample across the full timeline when preparing a limited model request.
  const indices = Array.from(
    { length: count },
    (_, i) =>
      available[
        count === 1 ? 0 : Math.round((i * (available.length - 1)) / (count - 1))
      ],
  );
  // Keep IPC and image buffers bounded and preserve original timeline order.
  for (let start = 0; start < indices.length; start += 4) {
    await Promise.all(
      indices.slice(start, start + 4).map(async (index) => {
        const event = events[index];
        const id = event.screenshotAsset!.id;
        const screenshot = await loadScreenshot(id);
        if (!screenshot)
          throw new Error(`Recorder screenshot asset is unavailable: ${id}`);
        events[index] = {
          ...event,
          screenshotAsset: undefined,
          screenshotWithBox: screenshot,
        };
      }),
    );
  }
  return { ...session, events };
}

function getElectronShell(): Pick<
  ElectronShellApi,
  'chooseFileSavePath' | 'writeFile'
> {
  const shell = (globalThis.window as Window | undefined)?.electronShell;
  if (!shell?.chooseFileSavePath || !shell?.writeFile) {
    throw new Error('Studio file export bridge is unavailable.');
  }
  return shell;
}

function isMissingGenericFileBridgeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('No handler registered') &&
    (message.includes('choose-file-save-path') ||
      message.includes('write-file'))
  );
}

function getExportMimeType(filters: SaveFileFilter[]) {
  const extension = filters[0]?.extensions[0];
  switch (extension) {
    case 'json':
      return 'application/json';
    case 'yaml':
    case 'yml':
      return 'application/x-yaml';
    case 'zip':
      return 'application/zip';
    case 'md':
    case 'markdown':
      return 'text/markdown';
    default:
      return 'text/plain';
  }
}

function base64ToBytes(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function triggerBrowserDownload(options: {
  defaultFileName: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
  filters: SaveFileFilter[];
}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('Studio file export bridge is unavailable.');
  }

  const data =
    options.encoding === 'base64'
      ? base64ToBytes(options.content)
      : options.content;
  const blob = new Blob([data], { type: getExportMimeType(options.filters) });
  downloadBlob(blob, options.defaultFileName);
}

function downloadBlob(blob: Blob, defaultFileName: string) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = defaultFileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => window.URL.revokeObjectURL(url), 0);
}

function sanitizeFileName(value: string) {
  return sanitizeMidsceneRecorderFileName(value);
}

function scalarToYaml(value: string | number | boolean) {
  return JSON.stringify(value);
}

function eventDescription(event: StudioRecordedEvent) {
  return getMidsceneRecorderEventDescription(event);
}

function markdownTableCell(value: string) {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>');
}

function createMarkdownReplayManifest(
  session: StudioRecordingSession,
  source: 'ai' | 'local-fallback',
) {
  type ManifestSemantic = {
    source: string;
    status: string;
    confidence?: string;
    error?: string;
    aiDescribe?: {
      verifyPassed?: boolean;
      deepLocate?: boolean;
      centerDistance?: number;
      annotatedScreenshotPath?: string;
    };
    fallbackFrom?: ManifestSemantic;
  };
  const serializeSemantic = (
    semantic: ReturnType<typeof getMidsceneRecorderSemantic>,
  ): ManifestSemantic | undefined => {
    if (!semantic) {
      return undefined;
    }
    return {
      source: semantic.source,
      status: semantic.status,
      confidence: semantic.confidence,
      ...(semantic.error ? { error: semantic.error } : {}),
      ...(semantic.aiDescribe
        ? {
            aiDescribe: {
              verifyPassed: semantic.aiDescribe.verifyPassed,
              deepLocate: semantic.aiDescribe.deepLocate,
              centerDistance: semantic.aiDescribe.centerDistance,
              annotatedScreenshotPath:
                semantic.aiDescribe.annotatedScreenshotPath,
            },
          }
        : {}),
      ...(semantic.fallbackFrom
        ? { fallbackFrom: serializeSemantic(semantic.fallbackFrom) }
        : {}),
    };
  };
  const events = session.events.map((event) => {
    const semantic = getMidsceneRecorderSemantic(event);
    return {
      hashId: event.hashId,
      type: event.type,
      semantic: serializeSemantic(semantic) || {
        source: 'heuristic',
        status: 'ready',
        confidence: 'low',
      },
    };
  });
  const descriptionSourceCounts = events.reduce<Record<string, number>>(
    (counts, event) => {
      counts[event.semantic.source] = (counts[event.semantic.source] || 0) + 1;
      return counts;
    },
    {},
  );

  return JSON.stringify(
    {
      artifact: 'markdown-replay',
      markdownSource: source,
      aiGenerated: source === 'ai',
      sessionId: session.id,
      sessionName: session.name,
      exportedAt: new Date().toISOString(),
      descriptionSourceCounts,
      events,
    },
    null,
    2,
  );
}

function targetText(session: StudioRecordingSession) {
  return (
    session.url ||
    session.target.values.url ||
    session.target.label ||
    session.target.deviceId ||
    'Recorded target'
  );
}

function stepText(event: StudioRecordedEvent) {
  const description = eventDescription(event);
  switch (event.type) {
    case 'navigation':
      return event.url ? `Open ${event.url}` : description;
    case 'click': {
      const semantic = getMidsceneRecorderSemantic(event);
      return semantic?.elementDescription
        ? `Tap "${description}"`
        : `Tap the recorded target. Recorded hint: ${description}`;
    }
    case 'input':
      return `Input ${JSON.stringify(event.value || '')} into "${description}"`;
    case 'keydown':
      return `Press ${event.value || description}`;
    case 'scroll':
      return `Scroll as recorded: ${description}`;
    default:
      return description;
  }
}

function eventToYamlFlow(event: StudioRecordedEvent) {
  const description = eventDescription(event);
  switch (event.type) {
    case 'click':
      return [`      - aiTap: ${scalarToYaml(description)}`];
    case 'input':
      return [
        `      - aiInput: ${scalarToYaml(description)}`,
        `        value: ${scalarToYaml(event.value || '')}`,
      ];
    case 'keydown':
      return [`      - aiKeyboardPress: ${scalarToYaml(event.value || '')}`];
    case 'scroll':
      return [`      - aiAction: ${scalarToYaml(description)}`];
    case 'navigation':
      return [`      - aiAction: ${scalarToYaml(description)}`];
    default:
      return [`      - aiAction: ${scalarToYaml(description)}`];
  }
}

export function generateStudioRecorderJson(session: StudioRecordingSession) {
  return JSON.stringify(session, null, 2);
}

export function generateStudioRecorderMarkdown(
  sessions: StudioRecordingSession[],
) {
  const lines = ['# Midscene Studio Recordings', ''];
  for (const session of sessions) {
    lines.push(
      `## ${session.name}`,
      '',
      `- Platform: ${session.target.platformId}`,
      `- Target: ${
        session.url ||
        session.target.label ||
        session.target.deviceId ||
        'Unknown'
      }`,
      session.description ? `- Description: ${session.description}` : '',
      `- Events: ${session.events.length}`,
      `- Updated: ${new Date(session.updatedAt).toISOString()}`,
      '',
      '| # | Type | Description |',
      '| --- | --- | --- |',
    );
    if (session.events.length === 0) {
      lines.push('| - | - | No events recorded |');
    } else {
      session.events.forEach((event, index) => {
        lines.push(
          `| ${index + 1} | ${event.type} | ${markdownTableCell(eventDescription(event))} |`,
        );
      });
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

export function generateStudioRecorderYaml(session: StudioRecordingSession) {
  const lines = [
    '# Generated locally from recorded events, not AI-generated.',
    '# Generate YAML in Studio before replaying for higher fidelity.',
    `# Generated from Midscene Studio Recorder: ${session.name}`,
    `${session.target.platformId}:`,
  ];

  if (session.target.values.wdaBaseUrl === '${WDA_BASE_URL}') {
    lines.splice(
      3,
      0,
      '# Set WDA_BASE_URL to the original WDA gateway URL before replay.',
    );
  }
  if (session.target.values.wdaMjpegUrl === '${WDA_MJPEG_URL}') {
    lines.splice(
      3,
      0,
      '# Set WDA_MJPEG_URL to the original MJPEG URL before replay.',
    );
  }
  if (session.target.values.sessionId === '${WDA_SESSION_ID}') {
    lines.splice(
      3,
      0,
      '# Set WDA_SESSION_ID to the existing WDA session ID before replay.',
    );
  }

  const targetValues = Object.entries(session.target.values);
  if (targetValues.length > 0) {
    for (const [key, value] of targetValues) {
      lines.push(`  ${key}: ${scalarToYaml(value)}`);
    }
  } else {
    lines.push('  # No target metadata recorded');
  }

  lines.push(
    '',
    'tasks:',
    `  - name: ${scalarToYaml(session.name)}`,
    '    flow:',
  );
  if (session.events.length === 0) {
    lines.push('      - aiAssert: "Recording has no events yet"');
  } else {
    for (const event of session.events) {
      lines.push(...eventToYamlFlow(event));
    }
  }

  return `${lines.join('\n')}\n`;
}

export function generateStudioRecorderMarkdownReplay(
  session: StudioRecordingSession,
) {
  const lines = [
    `# ${session.name}`,
    '',
    '> Generated locally from recorded events, not AI-generated. Generate Markdown in Studio before replaying for higher fidelity.',
    '',
    '## Goal',
    'Reproduce the recorded user workflow exactly.',
    '',
    '## Target',
    `- Platform: ${session.target.platformId}`,
    `- Start target: ${targetText(session)}`,
    '',
    '## Replay rules',
    '- Follow the steps in order.',
    '- Do not invent alternative navigation paths.',
    '- If a referenced target cannot be found, stop and report the missing step.',
    '',
    '## Steps',
  ];

  if (session.events.length === 0) {
    lines.push('1. Stop. This recording has no events to replay.');
  } else {
    session.events.forEach((event, index) => {
      lines.push(`${index + 1}. ${stepText(event)}`);
    });
  }

  return `${lines.join('\n')}\n`;
}

export function generateStudioRecorderPlaywright(
  session: StudioRecordingSession,
) {
  if (session.target.platformId !== 'web') {
    return null;
  }

  const url = String(session.target.values.url || '');
  const lines = [
    "import { test, expect } from '@playwright/test';",
    '',
    `test(${JSON.stringify(session.name)}, async ({ page }) => {`,
  ];

  if (url) {
    lines.push(`  await page.goto(${JSON.stringify(url)});`);
  }

  for (const event of session.events) {
    const description = eventDescription(event);
    switch (event.type) {
      case 'click':
        lines.push(`  // ${description}`);
        lines.push(
          `  await page.mouse.click(${event.elementRect?.x ?? 0}, ${
            event.elementRect?.y ?? 0
          });`,
        );
        break;
      case 'input':
        lines.push(`  // ${description}`);
        lines.push(
          `  await page.keyboard.type(${JSON.stringify(event.value || '')});`,
        );
        break;
      case 'keydown':
        lines.push(
          `  await page.keyboard.press(${JSON.stringify(event.value || '')});`,
        );
        break;
      case 'navigation':
        if (event.actionType === 'GoBack') {
          lines.push('  await page.goBack();');
        } else if (event.actionType === 'GoForward') {
          lines.push('  await page.goForward();');
        } else if (event.actionType === 'Reload') {
          lines.push('  await page.reload();');
        } else if (event.url) {
          lines.push(`  await page.goto(${JSON.stringify(event.url)});`);
        } else {
          lines.push(`  // ${description}`);
        }
        break;
      default:
        lines.push(`  // ${description}`);
    }
  }

  lines.push('  await expect(page).toBeDefined();', '});', '');
  return lines.join('\n');
}

export async function createStudioRecorderZip(
  sessions: StudioRecordingSession[],
  loadSession?: (
    session: StudioRecordingSession,
  ) => Promise<StudioRecordingSession>,
) {
  const zip = new JSZip();
  zip.file('recordings.md', generateStudioRecorderMarkdown(sessions));
  for (const [index, original] of sessions.entries()) {
    const session = loadSession ? await loadSession(original) : original;
    const folder =
      sessions.length > 1 ? `markdown/session-${index + 1}` : 'markdown';
    const baseName = `${sanitizeFileName(session.name)}-${session.id}`;
    const markdownSource = session.generatedCode?.markdown
      ? 'ai'
      : 'local-fallback';
    const markdown =
      session.generatedCode?.markdown ||
      generateStudioRecorderMarkdownReplay(session);
    zip.file(`${folder}/${baseName}.md`, markdown);
    zip.file(
      `${folder}/${baseName}.manifest.json`,
      createMarkdownReplayManifest(session, markdownSource),
    );
    for (const screenshot of createMidsceneRecorderMarkdownScreenshotAssets(
      session.events,
      { maxScreenshots: session.events.length, preserveEventPaths: true },
    )) {
      zip.file(
        `${folder}/${screenshot.relativePath.replace(/^\.\//, '')}`,
        screenshot.base64Data,
        { base64: true },
      );
    }
    zip.file(
      `${baseName}.yaml`,
      session.generatedCode?.yaml || generateStudioRecorderYaml(session),
    );
    const playwright =
      session.generatedCode?.playwright ||
      generateStudioRecorderPlaywright(session);
    if (playwright) {
      zip.file(`${baseName}.spec.ts`, playwright);
    }
  }
  return zip;
}

export function createStudioRecorderMarkdownZip(
  session: StudioRecordingSession,
) {
  const zip = new JSZip();
  const markdownSource = session.generatedCode?.markdown
    ? 'ai'
    : 'local-fallback';
  const markdown =
    session.generatedCode?.markdown ||
    generateStudioRecorderMarkdownReplay(session);
  zip.file('recording.md', markdown);
  zip.file(
    'recording.manifest.json',
    createMarkdownReplayManifest(session, markdownSource),
  );
  for (const screenshot of createMidsceneRecorderMarkdownScreenshotAssets(
    session.events,
    { maxScreenshots: session.events.length, preserveEventPaths: true },
  )) {
    zip.file(
      screenshot.relativePath.replace(/^\.\//, ''),
      screenshot.base64Data,
      {
        base64: true,
      },
    );
  }
  return zip;
}

// Large ZIPs can exceed both the IPC message limit and V8's maximum
// string length when encoded as base64. Keep them binary in the renderer.
export async function saveStudioRecorderArchive(
  sessions: StudioRecordingSession[],
  options: {
    title: string;
    defaultFileName: string;
    create: () => Promise<JSZip>;
  },
) {
  let bytes = 0;
  for (const session of sessions) {
    for (const event of session.events) {
      bytes +=
        event.screenshotAsset?.bytes ??
        (
          event.screenshotWithBox ||
          event.screenshotBefore ||
          event.screenshotAfter ||
          ''
        ).length;
    }
  }
  if (bytes > 64 * 1024 * 1024) {
    const zip = await options.create();
    const blob = await zip.generateAsync({ type: 'blob', streamFiles: true });
    downloadBlob(blob, options.defaultFileName);
    return;
  }
  await saveStudioRecorderFile({
    title: options.title,
    defaultFileName: options.defaultFileName,
    filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
    content: async () =>
      (await options.create()).generateAsync({ type: 'base64' }),
    encoding: 'base64',
  });
}

export async function saveStudioRecorderFile(options: {
  defaultFileName: string;
  content: string | (() => Promise<string>);
  filters: SaveFileFilter[];
  title: string;
  encoding?: 'utf-8' | 'base64';
}) {
  let pending: Promise<string> | undefined;
  const content = () => {
    pending ??=
      typeof options.content === 'function'
        ? options.content()
        : Promise.resolve(options.content);
    return pending;
  };
  const download = async () =>
    triggerBrowserDownload({ ...options, content: await content() });
  let shell: Pick<ElectronShellApi, 'chooseFileSavePath' | 'writeFile'>;
  try {
    shell = getElectronShell();
  } catch {
    await download();
    return;
  }

  try {
    const path = await shell.chooseFileSavePath({
      title: options.title,
      defaultFileName: options.defaultFileName,
      filters: options.filters,
    });
    if (!path) {
      return;
    }
    await shell.writeFile({
      path,
      content: await content(),
      encoding: options.encoding || 'utf-8',
    });
  } catch (error) {
    if (isMissingGenericFileBridgeError(error)) {
      await download();
      return;
    }
    throw error;
  }
}

export function getStudioRecorderExportVariantFileName(
  session: StudioRecordingSession,
  variant: string,
  extension: string,
) {
  return `${sanitizeFileName(session.name)}-${sanitizeFileName(variant)}.${extension}`;
}
