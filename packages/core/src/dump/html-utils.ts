import {
  closeSync,
  createReadStream,
  openSync,
  readSync,
  statSync,
} from 'node:fs';
import { open as openAsync } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { gunzipSync, gzip, gzipSync } from 'node:zlib';
import {
  REPORT_ARTIFACT_SCRIPT_TYPE,
  assertReportArtifactPath,
} from '@midscene/shared/report-artifact';
import { antiEscapeScriptTag, escapeScriptTag } from '@midscene/shared/utils';
import {
  TEST_RUN_REPORT_SCRIPT_TYPE,
  type TestRunReportDump,
} from '../test-run-report';
import type { AIUsageInfo, IReportActionDump, ModelBrief } from '../types';
import {
  type DecodeInlineImageOptions,
  type DeltaImagePayload,
  type RawInlineImageEntry,
  decodeInlineImageEntryAsync,
} from './report-image-codec';

const gzipAsync = typeof gzip === 'function' ? promisify(gzip) : undefined;
const canGzipSync = typeof gzipSync === 'function';

export const DUMP_ENCODING_GZIP_BASE64 = 'gzip-base64';
export const IMAGE_ENCODING_DELTA = 'delta';
export const DUMP_COMPRESS_MIN_BYTES = 16 * 1024;

export function encodeGzipBase64Sync(text: string): string {
  if (!canGzipSync) {
    throw new Error('encodeGzipBase64Sync is only available in Node.js');
  }
  return gzipSync(Buffer.from(text, 'utf8'), { level: 6 }).toString('base64');
}

export async function encodeGzipBase64Async(text: string): Promise<string> {
  if (!gzipAsync) {
    throw new Error('encodeGzipBase64Async is only available in Node.js');
  }
  const compressed = await gzipAsync(Buffer.from(text, 'utf8'), { level: 6 });
  return compressed.toString('base64');
}

export function isGzipEncodedOpenTag(openTag: string): boolean {
  return /(?:^|\s)data-encoding\s*=\s*["']gzip-base64["']/i.test(openTag);
}

/** Decode dump script content whether stored as plain escaped JSON or gzip-base64. */
export function decodeDumpTagContent(openTag: string, content: string): string {
  if (isGzipEncodedOpenTag(openTag)) {
    const trimmed = content.trim();
    if (!trimmed) return '';
    if (typeof gunzipSync !== 'function') {
      throw new Error(
        'Cannot decode gzip-base64 dump synchronously outside Node.js',
      );
    }
    return gunzipSync(Buffer.from(trimmed, 'base64')).toString('utf8');
  }
  return antiEscapeScriptTag(content);
}

export const escapeContent = escapeScriptTag;
export const unescapeContent = antiEscapeScriptTag;

function cleanHtmlCommentValue(value: unknown): string {
  return String(value ?? 'N/A')
    .replace(/\0/g, '')
    .replace(/--/g, '- -');
}

function formatModelBriefForAgent(brief: ModelBrief): string {
  const intent = brief.intent || 'default';
  const model = brief.name || 'unknown';
  const description = brief.modelDescription
    ? ` (${brief.modelDescription})`
    : '';
  return `${intent}: ${model}${description}`;
}

function hasUsageModelInfo(usage?: AIUsageInfo): usage is AIUsageInfo {
  return Boolean(
    usage &&
      (usage.model_name ||
        usage.response_model_name ||
        usage.model_description ||
        usage.intent),
  );
}

function formatUsageModelForAgent(source: string, usage: AIUsageInfo): string {
  const intent = usage.intent || source;
  const model = usage.model_name || usage.response_model_name || 'unknown';
  const description = usage.model_description
    ? ` (${usage.model_description})`
    : '';
  return `${intent}: ${model}${description}`;
}

function collectUsageModelsForAgent(report: IReportActionDump): string {
  const models = new Map<string, string>();
  const executions = Array.isArray(report.executions) ? report.executions : [];
  for (const execution of executions) {
    const tasks = Array.isArray(execution.tasks) ? execution.tasks : [];
    for (const task of tasks) {
      const taskWithUsage = task as {
        usage?: AIUsageInfo;
        searchAreaUsage?: AIUsageInfo;
      };
      const usages: Array<[string, AIUsageInfo | undefined]> = [
        ['main', taskWithUsage.usage],
        ['searchArea', taskWithUsage.searchAreaUsage],
      ];

      for (const [source, usage] of usages) {
        if (!hasUsageModelInfo(usage)) {
          continue;
        }
        const formatted = formatUsageModelForAgent(source, usage);
        models.set(formatted, formatted);
      }
    }
  }

  return Array.from(models.values()).join('; ');
}

export function generateAgentReportComment(report: IReportActionDump): string {
  const executions = Array.isArray(report.executions) ? report.executions : [];
  const taskCount = executions.reduce(
    (sum, execution) =>
      sum + (Array.isArray(execution.tasks) ? execution.tasks.length : 0),
    0,
  );
  const modelBriefs = report.modelBriefs?.length
    ? report.modelBriefs.map(formatModelBriefForAgent).join('; ')
    : collectUsageModelsForAgent(report) || 'No model metadata recorded';

  const lines = [
    'For Agent Analysis:',
    `Report: ${cleanHtmlCommentValue(report.groupName)}`,
    `SDK: ${cleanHtmlCommentValue(report.sdkVersion)}`,
    `Device: ${cleanHtmlCommentValue(report.deviceType)}`,
    `Executions: ${executions.length}; Tasks: ${taskCount}`,
    `Models: ${cleanHtmlCommentValue(modelBriefs)}`,
    'Structured report JSON is stored in script[type="midscene_web_dump"] tags near this comment.',
    'Screenshots are stored as script[type="midscene-image"] tags or files referenced by screenshot refs.',
    'For AI analysis, inspect each execution task for type, status, timing, param, output, usage, searchAreaUsage, recorder, and screenshot refs.',
    'Use the Markdown export when available; it contains the same report context plus image links for agent review.',
  ];

  return `\n<!--\n${lines.join('\n')}\n-->\n`;
}

function htmlScriptCloseTag(): string {
  // biome-ignore lint/style/useTemplate: keep this token runtime-built for inline report bundles
  return String.fromCharCode(60) + '/script>';
}

/** Directory reports declare their data entry separately from the Viewer. */
export function generateReportArtifactScriptTag(path: string): string {
  assertReportArtifactPath(path);
  return [
    String.fromCharCode(60),
    'script type="',
    REPORT_ARTIFACT_SCRIPT_TYPE,
    '">',
    JSON.stringify(path),
    htmlScriptCloseTag(),
  ].join('');
}

function reportArtifactPathExtractor(filePath: string) {
  let result: string | undefined;
  return {
    get path() {
      return result;
    },
    visit: (content: string) => {
      const tagEnd = content.indexOf('>');
      const type = content
        .slice(0, tagEnd)
        .match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i)?.[1];
      if (type !== REPORT_ARTIFACT_SCRIPT_TYPE) return false;
      if (result !== undefined)
        throw new Error(
          `Report contains multiple artifact entries: ${filePath}`,
        );
      const path: unknown = JSON.parse(
        unescapeContent(content.slice(tagEnd + 1)),
      );
      assertReportArtifactPath(path);
      result = path;
      return false;
    },
  };
}

export function extractReportArtifactPathSync(
  filePath: string,
): string | undefined {
  const extractor = reportArtifactPathExtractor(filePath);
  streamScanTags(
    filePath,
    `${String.fromCharCode(60)}script`,
    htmlScriptCloseTag(),
    extractor.visit,
  );
  return extractor.path;
}

export async function extractReportArtifactPathAsync(
  filePath: string,
): Promise<string | undefined> {
  const extractor = reportArtifactPathExtractor(filePath);
  await streamScanTagsAsync(
    filePath,
    `${String.fromCharCode(60)}script`,
    htmlScriptCloseTag(),
    extractor.visit,
  );
  return extractor.path;
}

/** Consume complete elements so dump-tag strings in the Viewer are never payloads. */
export async function streamDumpScriptsAsync(
  filePath: string,
  visitor: (dump: { openTag: string; content: string }) => boolean,
): Promise<void> {
  await streamScanTagsAsync(
    filePath,
    `${String.fromCharCode(60)}script`,
    htmlScriptCloseTag(),
    (content) => {
      const tagEnd = content.indexOf('>');
      const openTag = `${String.fromCharCode(60)}script${content.slice(0, tagEnd + 1)}`;
      const type = content
        .slice(0, tagEnd)
        .match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i)?.[1];
      return type === 'midscene_web_dump'
        ? visitor({
            openTag,
            content: decodeDumpTagContent(openTag, content.slice(tagEnd + 1)),
          })
        : false;
    },
  );
}

/** Avoid raw close tokens: this writer itself is bundled into report HTML. */
export function generateTestRunReportScriptTag(
  dump: TestRunReportDump,
  options?: { compress?: boolean },
): string {
  const json = JSON.stringify(dump);
  const compress =
    canGzipSync &&
    options?.compress !== false &&
    json.length >= DUMP_COMPRESS_MIN_BYTES;
  if (compress) {
    return [
      String.fromCharCode(60),
      'script type="',
      TEST_RUN_REPORT_SCRIPT_TYPE,
      '" data-encoding="',
      DUMP_ENCODING_GZIP_BASE64,
      '">',
      encodeGzipBase64Sync(json),
      htmlScriptCloseTag(),
      '\n',
    ].join('');
  }
  return [
    String.fromCharCode(60),
    'script type="',
    TEST_RUN_REPORT_SCRIPT_TYPE,
    '">\n',
    escapeScriptTag(json),
    '\n',
    htmlScriptCloseTag(),
    '\n',
  ].join('');
}

export function extractTestRunReportDumpSync(
  filePath: string,
): TestRunReportDump | undefined {
  let result: TestRunReportDump | undefined;
  // Consume executable scripts as whole elements: the embedded viewer itself
  // contains report-writer source with data-tag strings that are not payloads.
  const openTag = `${String.fromCharCode(60)}script`;
  streamScanTags(filePath, openTag, htmlScriptCloseTag(), (content) => {
    const tagEnd = content.indexOf('>');
    const attributes = content.slice(0, tagEnd);
    const type = attributes.match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i)?.[1];
    if (type !== TEST_RUN_REPORT_SCRIPT_TYPE) return false;
    if (result)
      throw new Error(
        `Report contains multiple Midscene Test dumps: ${filePath}`,
      );
    const fullOpenTag = `${openTag}${attributes}>`;
    const parsed = JSON.parse(
      decodeDumpTagContent(fullOpenTag, content.slice(tagEnd + 1)),
    );
    if (
      parsed?.schemaVersion !== 1 ||
      parsed?.kind !== 'test-runner' ||
      !Array.isArray(parsed.projects)
    )
      throw new Error(`Invalid Midscene Test report dump: ${filePath}`);
    result = parsed;
    return false;
  });
  return result;
}

/** Chunk size for streaming file operations (64KB) */
export const STREAMING_CHUNK_SIZE = 64 * 1024;

/**
 * Callback for processing matched tags during streaming.
 * @param content - The content between open and close tags
 * @returns true to stop scanning, false to continue
 */
type TagMatchCallback = (content: string) => boolean;

class StreamingTagMatcher {
  private leftover = '';
  private capturing = false;
  private currentContent = '';

  constructor(
    private readonly openTag: string,
    private readonly closeTag: string,
    private readonly onMatch: TagMatchCallback,
  ) {}

  push(nextChunk: string): boolean {
    const chunk = this.leftover + nextChunk;
    this.leftover = '';
    let searchStart = 0;

    while (searchStart < chunk.length) {
      if (!this.capturing) {
        const startIndex = chunk.indexOf(this.openTag, searchStart);
        if (startIndex === -1) {
          const retainedSuffixLength = Math.max(0, this.openTag.length - 1);
          this.leftover = retainedSuffixLength
            ? chunk.slice(-retainedSuffixLength)
            : '';
          return false;
        }
        this.capturing = true;
        searchStart = startIndex + this.openTag.length;
      }

      const endIndex = chunk.indexOf(this.closeTag, searchStart);
      if (endIndex !== -1) {
        this.currentContent += chunk.slice(searchStart, endIndex);
        if (this.onMatch(this.currentContent)) return true;
        this.capturing = false;
        this.currentContent = '';
        searchStart = endIndex + this.closeTag.length;
        continue;
      }

      const retainedSuffixLength = Math.max(0, this.closeTag.length - 1);
      const contentEnd = Math.max(
        searchStart,
        chunk.length - retainedSuffixLength,
      );
      this.currentContent += chunk.slice(searchStart, contentEnd);
      this.leftover = chunk.slice(contentEnd);
      return false;
    }

    return false;
  }
}

/**
 * Stream through a file and find tags matching the pattern.
 * Memory usage: O(chunk_size + tag_size), not O(file_size).
 *
 * @param filePath - Absolute path to the file
 * @param openTag - Opening tag to search for
 * @param closeTag - Closing tag
 * @param onMatch - Callback for each matched tag content
 */
export function streamScanTags(
  filePath: string,
  openTag: string,
  closeTag: string,
  onMatch: TagMatchCallback,
): void {
  const fd = openSync(filePath, 'r');
  const fileSize = statSync(filePath).size;
  const buffer = Buffer.alloc(STREAMING_CHUNK_SIZE);
  const decoder = new StringDecoder('utf8');
  const matcher = new StreamingTagMatcher(openTag, closeTag, onMatch);
  let position = 0;

  try {
    while (position < fileSize) {
      const bytesRead = readSync(fd, buffer, 0, STREAMING_CHUNK_SIZE, position);
      position += bytesRead;
      if (matcher.push(decoder.write(buffer.subarray(0, bytesRead)))) return;
    }
    matcher.push(decoder.end());
  } finally {
    closeSync(fd);
  }
}

/** Asynchronously stream tags without blocking the Node.js event loop. */
export async function streamScanTagsAsync(
  filePath: string,
  openTag: string,
  closeTag: string,
  onMatch: TagMatchCallback,
): Promise<void> {
  const handle = await openAsync(filePath, 'r');
  const buffer = Buffer.alloc(STREAMING_CHUNK_SIZE);
  const decoder = new StringDecoder('utf8');
  let position = 0;
  const matcher = new StreamingTagMatcher(openTag, closeTag, onMatch);

  try {
    while (true) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        STREAMING_CHUNK_SIZE,
        position,
      );
      if (bytesRead === 0) {
        matcher.push(decoder.end());
        return;
      }
      position += bytesRead;
      if (matcher.push(decoder.write(buffer.subarray(0, bytesRead)))) return;
    }
  } finally {
    await handle.close();
  }
}

/**
 * Synchronously extract a specific image's base64 data from an HTML file by its id.
 * Uses streaming to avoid loading the entire file into memory.
 *
 * @param htmlPath - Absolute path to the HTML file
 * @param imageId - The id of the image to extract
 * @returns The base64 data string, or null if not found
 */
export function extractImageByIdSync(
  htmlPath: string,
  imageId: string,
): string | null {
  const targetPrefix = `<script type="midscene-image" data-id="${imageId}"`;
  const closeTag = htmlScriptCloseTag();

  let result: string | null = null;
  let isDelta = false;

  streamScanTags(htmlPath, targetPrefix, closeTag, (content) => {
    const tagEnd = content.indexOf('>');
    if (tagEnd === -1) return false;
    const attrs = content.slice(0, tagEnd);
    if (/(?:^|\s)data-encoding\s*=\s*["']delta["']/i.test(attrs)) {
      isDelta = true;
      return true;
    }
    result = unescapeContent(content.slice(tagEnd + 1));
    return true; // Stop after first match
  });

  if (isDelta) {
    throw new Error(
      `Cannot synchronously extract delta-encoded inline image "${imageId}" from ${htmlPath}; use extractImageByIdAsync instead.`,
    );
  }

  return result;
}

function hasCompleteDeltaChain(
  targetId: string,
  entries: ReadonlyMap<string, RawInlineImageEntry>,
): boolean {
  const seen = new Set<string>();
  let currentId: string | undefined = targetId;
  while (currentId) {
    if (seen.has(currentId)) return true;
    seen.add(currentId);
    const entry = entries.get(currentId);
    if (!entry) return false;
    if (entry.encoding !== IMAGE_ENCODING_DELTA) return true;
    try {
      const payload = JSON.parse(entry.content) as DeltaImagePayload;
      currentId = payload.b;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Asynchronously extract and reconstruct a specific image's data URI from an HTML file
 * by its id, transparently resolving delta-encoded image chains.
 * Stops scanning as soon as the target image and its full dependency chain are found.
 */
export async function extractImageByIdAsync(
  htmlPath: string,
  imageId: string,
  options?: DecodeInlineImageOptions,
): Promise<string | null> {
  const entries = new Map<string, RawInlineImageEntry>();
  for await (const image of streamInlineReportImagesAsync(htmlPath)) {
    entries.set(image.id, { content: image.data, encoding: image.encoding });
    if (entries.has(imageId) && hasCompleteDeltaChain(imageId, entries)) {
      break;
    }
  }
  if (!entries.has(imageId)) return null;
  return decodeInlineImageEntryAsync(imageId, entries, undefined, options);
}

/**
 * Stream image script tags from source file directly to output file.
 * Memory usage: O(single_image_size), not O(all_images_size).
 *
 * @param srcFilePath - Source HTML file path
 * @param destFilePath - Destination file path to append to
 * @param writtenImageIds - IDs already written to the destination
 */
export function streamImageScriptsToFile(
  srcFilePath: string,
  destFilePath: string,
  writtenImageIds: Set<string> = new Set(),
): void {
  const { appendFileSync } = require('node:fs');
  const openTag = '<script type="midscene-image"';
  const closeTag = htmlScriptCloseTag();

  streamScanTags(srcFilePath, openTag, closeTag, (content) => {
    const imageId = parseImageScriptId(content);
    if (!imageId || writtenImageIds.has(imageId)) {
      return false;
    }
    // Write complete tag immediately to destination, don't accumulate
    appendFileSync(destFilePath, `${openTag}${content}${closeTag}\n`);
    writtenImageIds.add(imageId);
    return false; // Continue scanning for more tags
  });
}

function parseImageScriptId(contentAfterType: string): string | null {
  const match =
    /^ data-id="([a-z0-9_-]{1,128})"(?:\s+data-encoding="[a-z0-9_-]+")?>/i.exec(
      contentAfterType,
    );
  return match?.[1] ?? null;
}

/** Collect IDs of real inline image script tags without blocking on a large report. */
export async function collectImageScriptIds(
  filePath: string,
): Promise<Set<string>> {
  const imageIds = new Set<string>();
  const openTag = '<script type="midscene-image"';
  const closeTag = htmlScriptCloseTag();

  await streamScanTagsAsync(filePath, openTag, closeTag, (content) => {
    const imageId = parseImageScriptId(content);
    if (imageId) imageIds.add(imageId);
    return false;
  });
  return imageIds;
}

/**
 * Extract the LAST dump script content from HTML file using streaming.
 * Memory usage: O(dump_size), not O(file_size).
 *
 * @param filePath - Absolute path to the HTML file
 * @returns The dump script content (trimmed), or empty string if not found
 */
export function extractLastDumpScriptSync(filePath: string): string {
  let lastContent = '';
  streamDumpScriptsSync(filePath, ({ content }) => {
    lastContent = content.trim();
    return false;
  });
  return lastContent;
}

/**
 * Extract ALL dump script contents from an HTML file using streaming.
 * Each entry includes the full opening tag (for attribute extraction) and the content.
 *
 * @param filePath - Absolute path to the HTML file
 * @returns Array of { openTag, content } for each dump script found
 */
export function extractAllDumpScriptsSync(
  filePath: string,
): { openTag: string; content: string }[] {
  const results: { openTag: string; content: string }[] = [];
  streamDumpScriptsSync(filePath, (dumpScript) => {
    results.push(dumpScript);
    return false;
  });
  return results;
}

/**
 * Stream ALL dump scripts from an HTML file.
 * Calls onMatch for each dump script and keeps memory bounded to a single
 * dump script payload instead of accumulating every dump in memory.
 *
 * @param filePath - Absolute path to the HTML file
 * @param onMatch - Callback for each dump script; return true to stop early
 */
export function streamDumpScriptsSync(
  filePath: string,
  visitor: (dump: { openTag: string; content: string }) => boolean,
): void {
  streamScanTags(
    filePath,
    `${String.fromCharCode(60)}script`,
    htmlScriptCloseTag(),
    (content) => {
      const end = content.indexOf('>');
      const openTag = `${String.fromCharCode(60)}script${content.slice(0, end + 1)}`;
      const type = content
        .slice(0, end)
        .match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i)?.[1];
      return type === 'midscene_web_dump'
        ? visitor({
            openTag,
            content: decodeDumpTagContent(openTag, content.slice(end + 1)),
          })
        : false;
    },
  );
}

/** Visit one inline image at a time; never retain all image bytes from a report. */
function inlineImageElement(
  content: string,
): { id: string; data: string; encoding?: string } | undefined {
  const end = content.indexOf('>');
  const attributes = content.slice(0, end);
  const type = attributes.match(/(?:^|\s)type\s*=\s*["']([^"']+)["']/i)?.[1];
  const id = attributes.match(/(?:^|\s)data-id="([a-z0-9_-]{1,128})"/i)?.[1];
  const encoding = attributes.match(
    /(?:^|\s)data-encoding="([a-z0-9_-]{1,32})"/i,
  )?.[1];
  return type === 'midscene-image' && id
    ? { id, data: unescapeContent(content.slice(end + 1)), encoding }
    : undefined;
}

export function streamInlineReportImages(
  filePath: string,
  visit: (id: string, data: string, encoding?: string) => boolean,
): void {
  streamScanTags(
    filePath,
    `${String.fromCharCode(60)}script`,
    htmlScriptCloseTag(),
    (content) => {
      const image = inlineImageElement(content);
      return image ? visit(image.id, image.data, image.encoding) : false;
    },
  );
}

/** Async backpressure keeps report import memory bounded to one image or Viewer script. */
export async function* streamInlineReportImagesAsync(
  filePath: string,
): AsyncGenerator<{ id: string; data: string; encoding?: string }> {
  const open = `${String.fromCharCode(60)}script`;
  const close = htmlScriptCloseTag();
  let pending = '';
  let capturing = false;
  for await (const chunk of createReadStream(filePath, { encoding: 'utf8' })) {
    pending += chunk;
    while (true) {
      if (!capturing) {
        const start = pending.indexOf(open);
        if (start < 0) {
          pending = pending.slice(-(open.length - 1));
          break;
        }
        pending = pending.slice(start + open.length);
        capturing = true;
      }
      const end = pending.indexOf(close);
      if (end < 0) break;
      const content = pending.slice(0, end);
      pending = pending.slice(end + close.length);
      capturing = false;
      const image = inlineImageElement(content);
      if (image) yield image;
    }
  }
  if (capturing) throw new Error(`Unterminated report script in ${filePath}`);
}

export function parseImageScripts(html: string): Record<string, string> {
  const imageMap: Record<string, string> = {};
  const regex =
    /<script type="midscene-image" data-id="([^"]+)"(?:\s+data-encoding="([^"]+)")?>([\s\S]*?)<\/script>/g;

  for (const match of html.matchAll(regex)) {
    const [, id, , content] = match;
    imageMap[id] = unescapeContent(content);
  }

  return imageMap;
}

export function parseDumpScript(html: string): string {
  // Use string search instead of regex to avoid ReDoS vulnerability
  // Find the LAST dump script tag (template may contain similar patterns in bundled JS)
  const scriptOpenTag = '<script type="midscene_web_dump"';
  const closeTag = htmlScriptCloseTag();

  // Find the last occurrence of the opening tag
  const lastOpenIndex = html.lastIndexOf(scriptOpenTag);
  if (lastOpenIndex === -1) {
    throw new Error('No dump script found in HTML');
  }

  // Find the end of the opening tag (the '>' character)
  const tagEndIndex = html.indexOf('>', lastOpenIndex);
  if (tagEndIndex === -1) {
    throw new Error('No dump script found in HTML');
  }

  // Find the closing tag after the opening tag
  const closeIndex = html.indexOf(closeTag, tagEndIndex);
  if (closeIndex === -1) {
    throw new Error('No dump script found in HTML');
  }

  const openTag = html.substring(lastOpenIndex, tagEndIndex + 1);
  // Extract content between opening and closing tags
  const content = html.substring(tagEndIndex + 1, closeIndex);
  return decodeDumpTagContent(openTag, content);
}

export function parseDumpScriptAttributes(
  html: string,
): Record<string, string> {
  const regex = /<script type="midscene_web_dump"([^>]*)>/;
  const match = regex.exec(html);

  if (!match) {
    return {};
  }

  const attrString = match[1];
  const attributes: Record<string, string> = {};
  const attrRegex = /(\w+)="([^"]*)"/g;

  for (const attrMatch of attrString.matchAll(attrRegex)) {
    const [, key, value] = attrMatch;
    if (key !== 'type' && key !== 'data-encoding') {
      attributes[key] = decodeURIComponent(value);
    }
  }

  return attributes;
}

export function generateImageScriptTag(
  id: string,
  data: string,
  encoding?: string,
): string {
  // Do not use template string here, will cause bundle error with <script
  const closeTag = htmlScriptCloseTag();
  const encodingAttr = encoding ? ` data-encoding="${encoding}"` : '';
  return (
    // biome-ignore lint/style/useTemplate: <explanation>
    '<script type="midscene-image" data-id="' +
    id +
    '"' +
    encodingAttr +
    '>' +
    escapeContent(data) +
    closeTag
  );
}

/**
 * Inline script that fixes relative URL resolution for directory-mode reports.
 *
 * Problem: when a static server (e.g. `npx serve`) serves `name/index.html`
 * at URL `/name` (without trailing slash), relative paths like
 * `./screenshots/xxx.png` resolve to `/screenshots/xxx.png` instead of
 * `/name/screenshots/xxx.png`.
 *
 * Fix: dynamically insert a <base> tag so relative URLs resolve correctly.
 */
// Do not use template string here, will cause bundle error with <script
//
// The closing script tag is built at runtime so bundlers cannot inline the
// token that would prematurely close the report template's inline app bundle.
//
// Do NOT replace this with a string constant, hex escape (\x3c), or literal
// string concatenation. Bundlers may optimise those forms back to the unsafe
// token.
let _baseUrlFixScript: string;
export function getBaseUrlFixScript(): string {
  if (!_baseUrlFixScript) {
    const close = htmlScriptCloseTag();
    _baseUrlFixScript =
      // biome-ignore lint/style/useTemplate: see above
      '\n<script>(function(){' +
      'var p=window.location.pathname;' +
      'if(p.endsWith("/")||/\\.\\w+$/.test(p))return;' +
      'var b=document.createElement("base");' +
      'b.href=p+"/";' +
      'document.head.insertBefore(b,document.head.firstChild)' +
      '})()' +
      close +
      '\n';
  }
  return _baseUrlFixScript;
}

/**
 * Dump-script attribute that records how the report file stores screenshots.
 * Written by the report generator and the merger, read back when deciding
 * whether a report is in directory mode. Kept here, next to dump-tag
 * generation, so the writer and reader share one source of truth.
 */
export const DATA_SCREENSHOT_MODE_ATTR = 'data-screenshot-mode';

export function generateDumpScriptTag(
  json: string,
  attributes?: Record<string, string | number | boolean>,
  options?: { compress?: boolean },
): string {
  const closeTag = htmlScriptCloseTag();
  const shouldCompress =
    canGzipSync &&
    options?.compress === true &&
    json.length >= DUMP_COMPRESS_MIN_BYTES;
  const sanitizedAttributes: Record<string, string | number | boolean> = {};
  if (attributes) {
    for (const [k, v] of Object.entries(attributes)) {
      if (k !== 'data-encoding') {
        sanitizedAttributes[k] = v;
      }
    }
  }
  const mergedAttributes: Record<string, string | number | boolean> = {
    ...sanitizedAttributes,
    ...(shouldCompress ? { 'data-encoding': DUMP_ENCODING_GZIP_BASE64 } : {}),
  };
  let attrString = '';
  if (Object.keys(mergedAttributes).length > 0) {
    // Do not use template string here, will cause bundle error with <script
    attrString =
      // biome-ignore lint/style/useTemplate: <explanation>
      ' ' +
      Object.entries(mergedAttributes)
        // biome-ignore lint/style/useTemplate: <explanation>
        .map(([k, v]) => k + '="' + encodeURIComponent(v) + '"')
        .join(' ');
  }

  const body = shouldCompress
    ? encodeGzipBase64Sync(json)
    : escapeContent(json);

  // Do not use template string here, will cause bundle error with <script
  return (
    // biome-ignore lint/style/useTemplate: <explanation>
    '<script type="midscene_web_dump"' + attrString + '>' + body + closeTag
  );
}
