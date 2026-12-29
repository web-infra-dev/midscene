import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import {
  readReportRunnerDump,
  streamReportDumpScripts,
} from './dump/report-artifact-reader';
import {
  ReportImageExporter,
  collectReferencedInlineAssetIds,
} from './dump/report-image-export';
import { deriveCaseStatus } from './dump/task-status';
import {
  ReportMergingTool,
  collectDedupedExecutions,
  exportReportArtifact,
  splitReportHtmlByExecution,
  splitReportHtmlByExecutionAsync,
} from './report';
import { reportToMarkdown } from './report-markdown';
import { collectReportSummary } from './report-stats';
import type { ReportFileAttributes, TestStatus } from './types';
import { ReportActionDump } from './types';

type ReportCliToolResult = {
  isError: boolean;
  content: Array<{
    type: 'text';
    text: string;
  }>;
};

type ReportCliSchema = Record<string, z.ZodTypeAny>;

export interface ReportCliCommandDefinition {
  name: string;
  description: string;
  schema: ReportCliSchema;
  handler: (args: Record<string, unknown>) => Promise<ReportCliToolResult>;
}

export interface ReportCliCommandEntry {
  name: string;
  def: ReportCliCommandDefinition;
}

export type ConsumeReportFileAction =
  | 'split'
  | 'to-markdown'
  | 'merge-html'
  | 'export';

export interface ConsumeReportFileOptions {
  htmlPath: string;
  outputDir: string;
}

export type SplitReportFileOptions = ConsumeReportFileOptions;
export type ReportFileToMarkdownOptions = ConsumeReportFileOptions;

export interface MergeReportFilesOptions {
  htmlPaths: string[];
  outputDir?: string;
  outputName?: string;
  outputFormat?: 'single-html' | 'html-and-external-assets';
  overwrite?: boolean;
}

export interface MergeReportFilesResult {
  mergedReportPath: string;
}

async function markdownFromReport(
  htmlPath: string,
  outputDir: string,
): Promise<{ markdownFiles: string[]; screenshotFiles: string[] }> {
  const screenshotsDir = path.join(outputDir, 'screenshots');

  mkdirSync(outputDir, { recursive: true });
  mkdirSync(screenshotsDir, { recursive: true });

  const { baseDump, executions } = collectDedupedExecutions(htmlPath);

  const mergedReport = new ReportActionDump({
    sdkVersion: baseDump.sdkVersion,
    groupName: baseDump.groupName,
    groupDescription: baseDump.groupDescription,
    modelBriefs: baseDump.modelBriefs,
    deviceType: baseDump.deviceType,
    executions,
  });

  const images = new ReportImageExporter(htmlPath, screenshotsDir);
  await images.prepareAsync(collectReferencedInlineAssetIds(executions));
  const result = reportToMarkdown(mergedReport, {
    resolveScreenshotFileName: (attachment) =>
      images.write(
        attachment.sourceRef ?? {
          type: 'midscene_screenshot_ref',
          id: attachment.id,
          capturedAt: 0,
          mimeType: (attachment.mimeType ?? 'image/png') as
            | 'image/png'
            | 'image/jpeg',
          storage: 'inline',
        },
        attachment.base64Data,
      ),
  });

  const markdownFiles: string[] = [];

  const mdPath = path.join(outputDir, 'report.md');
  writeFileSync(mdPath, result.markdown, 'utf-8');
  markdownFiles.push(mdPath);

  return {
    markdownFiles,
    screenshotFiles: images.files,
  };
}

function resolveReportHtmlPath(htmlPath: string): string {
  const normalizedPath = path.resolve(htmlPath);

  if (!existsSync(normalizedPath)) {
    throw new Error(`report-tool: --htmlPath does not exist: ${htmlPath}`);
  }

  const stats = statSync(normalizedPath);
  if (!stats.isDirectory()) {
    return normalizedPath;
  }

  const indexHtmlPath = path.join(normalizedPath, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    throw new Error(
      `report-tool: "${htmlPath}" is not an HTML report file, and no index.html was found under this directory.`,
    );
  }

  return indexHtmlPath;
}

export function splitReportFile(options: SplitReportFileOptions): {
  executionJsonFiles: string[];
  screenshotFiles: string[];
} {
  const { htmlPath, outputDir } = options;
  if (!htmlPath) {
    throw new Error('splitReportFile: htmlPath is required');
  }

  if (!outputDir) {
    throw new Error('splitReportFile: outputDir is required');
  }

  const resolvedHtmlPath = resolveReportHtmlPath(htmlPath);
  return splitReportHtmlByExecution({
    htmlPath: resolvedHtmlPath,
    outputDir,
  });
}

/**
 * Async variant of `splitReportFile` that also decodes delta-encoded inline
 * screenshots before writing externalized files.
 */
export async function splitReportFileAsync(
  options: SplitReportFileOptions,
): Promise<{
  executionJsonFiles: string[];
  screenshotFiles: string[];
}> {
  const { htmlPath, outputDir } = options;
  if (!htmlPath) {
    throw new Error('splitReportFileAsync: htmlPath is required');
  }

  if (!outputDir) {
    throw new Error('splitReportFileAsync: outputDir is required');
  }

  const resolvedHtmlPath = resolveReportHtmlPath(htmlPath);
  return splitReportHtmlByExecutionAsync({
    htmlPath: resolvedHtmlPath,
    outputDir,
  });
}

export async function reportFileToMarkdown(
  options: ReportFileToMarkdownOptions,
): Promise<{ markdownFiles: string[]; screenshotFiles: string[] }> {
  const { htmlPath, outputDir } = options;
  if (!htmlPath) {
    throw new Error('reportFileToMarkdown: htmlPath is required');
  }

  if (!outputDir) {
    throw new Error('reportFileToMarkdown: outputDir is required');
  }

  const resolvedHtmlPath = resolveReportHtmlPath(htmlPath);
  return markdownFromReport(resolvedHtmlPath, outputDir);
}

const TEST_STATUS_VALUES: ReadonlySet<TestStatus> = new Set<TestStatus>([
  'passed',
  'failed',
  'timedOut',
  'skipped',
  'interrupted',
]);

const FAILING_TEST_STATUSES: ReadonlySet<TestStatus> = new Set<TestStatus>([
  'failed',
  'timedOut',
  'interrupted',
]);

/**
 * Reuse a `playwright_test_status` already recorded on the source report's dump
 * scripts (e.g. a Playwright-generated report carries the precise
 * timedOut/skipped/interrupted status). Returns undefined when the source has
 * no such attribute, so the caller can fall back to deriving from the dump.
 *
 * A single source report may bundle several executions (e.g. an already-merged
 * report), so surface a failing status if any execution failed — mirroring
 * `deriveCaseStatus`'s any-failure-wins semantics rather than taking the first
 * script's status and masking later failures.
 */
function readSourceTestStatus(htmlPath: string): TestStatus | undefined {
  const recorded: TestStatus[] = [];
  streamReportDumpScripts(htmlPath, ({ openTag }) => {
    const match = openTag.match(/playwright_test_status="([^"]*)"/);
    if (!match) return false;
    const status = decodeURIComponent(match[1]) as TestStatus;
    if (TEST_STATUS_VALUES.has(status)) {
      recorded.push(status);
    }
    return false;
  });
  if (recorded.length === 0) return undefined;
  return recorded.find((s) => FAILING_TEST_STATUSES.has(s)) ?? recorded[0];
}

function deriveReportAttributesFromHtml(
  htmlPath: string,
  index: number,
): ReportFileAttributes {
  const fallbackId = `${path.basename(path.dirname(htmlPath)) || path.basename(htmlPath, path.extname(htmlPath))}-${index + 1}`;
  const runnerDump = readReportRunnerDump(htmlPath);
  const recordedStatus = readSourceTestStatus(htmlPath);
  try {
    const { baseDump, executions } = collectDedupedExecutions(htmlPath);
    // Prefer a status the source report already recorded (keeps Playwright's
    // precise timedOut/skipped/interrupted); otherwise infer it from the dump
    // so a failing case is not silently merged in as passed.
    const testStatus =
      recordedStatus && FAILING_TEST_STATUSES.has(recordedStatus)
        ? recordedStatus
        : runnerDump?.status === 'failed'
          ? 'failed'
          : (recordedStatus ??
            (runnerDump ? 'passed' : deriveCaseStatus(executions)));
    return {
      testId: fallbackId,
      testTitle: baseDump.groupName || fallbackId,
      testDescription: baseDump.groupDescription ?? '',
      testDuration:
        runnerDump?.durationMs ??
        collectReportSummary({ executions }).timing.wallTimeMs ??
        0,
      testStatus,
    };
  } catch {
    return {
      testId: fallbackId,
      testTitle: fallbackId,
      testDescription: '',
      testDuration: 0,
      testStatus:
        recordedStatus && FAILING_TEST_STATUSES.has(recordedStatus)
          ? recordedStatus
          : runnerDump?.status === 'failed'
            ? 'failed'
            : (recordedStatus ?? 'passed'),
    };
  }
}

export function mergeReportFiles(
  options: MergeReportFilesOptions,
): MergeReportFilesResult {
  const {
    htmlPaths,
    outputDir,
    outputName,
    outputFormat,
    overwrite = false,
  } = options;
  if (!htmlPaths || htmlPaths.length === 0) {
    throw new Error('mergeReportFiles: htmlPaths is required');
  }

  const resolvedPaths = htmlPaths.map((p) => resolveReportHtmlPath(p));

  const tool = new ReportMergingTool();
  resolvedPaths.forEach((htmlPath, index) => {
    tool.append({
      reportFilePath: htmlPath,
      reportAttributes: deriveReportAttributesFromHtml(htmlPath, index),
    });
  });

  const mergedReportPath = tool.mergeReports(outputName ?? 'AUTO', {
    overwrite,
    outputDir,
    outputFormat,
  });

  if (!mergedReportPath) {
    throw new Error('mergeReportFiles: failed to produce a merged report');
  }

  return { mergedReportPath };
}

/**
 * Async variant of `mergeReportFiles` that supports decoding delta-encoded
 * inline screenshots when merging into `html-and-external-assets` directory format.
 */
export async function mergeReportFilesAsync(
  options: MergeReportFilesOptions,
): Promise<MergeReportFilesResult> {
  const {
    htmlPaths,
    outputDir,
    outputName,
    outputFormat,
    overwrite = false,
  } = options;
  if (!htmlPaths || htmlPaths.length === 0) {
    throw new Error('mergeReportFilesAsync: htmlPaths is required');
  }

  const resolvedPaths = htmlPaths.map((p) => resolveReportHtmlPath(p));

  const tool = new ReportMergingTool();
  resolvedPaths.forEach((htmlPath, index) => {
    tool.append({
      reportFilePath: htmlPath,
      reportAttributes: deriveReportAttributesFromHtml(htmlPath, index),
    });
  });

  const mergedReportPath = await tool.mergeReportsAsync(outputName ?? 'AUTO', {
    overwrite,
    outputDir,
    outputFormat,
  });

  if (!mergedReportPath) {
    throw new Error('mergeReportFilesAsync: failed to produce a merged report');
  }

  return { mergedReportPath };
}

function normalizeHtmlReportArg(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw)) {
    return raw.filter(
      (p): p is string => typeof p === 'string' && p.length > 0,
    );
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  return undefined;
}

const reportCommandDefinition: ReportCliCommandDefinition = {
  name: 'report-tool',
  description:
    'Transform Midscene report artifacts, including splitting executions, converting to markdown, merging multiple reports, and exporting portable reports in either storage format.',
  schema: {
    action: z
      .enum(['split', 'to-markdown', 'merge-html', 'export'])
      .optional()
      .describe(
        'Report action to run. Supports: split, to-markdown, merge-html, export. Defaults to split.',
      ),
    htmlPath: z
      .string()
      .optional()
      .describe(
        'Input report HTML path (e.g. ./report/index.html). Used by split, to-markdown, and export.',
      ),
    htmlReport: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe(
        'Input report HTML path for the merge action. Repeat the flag to merge multiple reports (e.g. --htmlReport ./a/index.html --htmlReport ./b.html).',
      ),
    outputDir: z
      .string()
      .optional()
      .describe(
        'Output directory for generated report artifacts. For merge, defaults to the Midscene report directory.',
      ),
    outputName: z
      .string()
      .optional()
      .describe(
        'Output report file/directory name (without .html). Merge generates a name; export uses the input name by default.',
      ),
    overwrite: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe('Overwrite an existing output report for merge or export.'),
    outputFormat: z
      .enum(['single-html', 'html-and-external-assets'])
      .optional()
      .describe(
        'Final delivery format for merge and export. Defaults to single-html.',
      ),
  },
  handler: async (args) => {
    const {
      action = 'split',
      htmlPath,
      htmlReport,
      outputDir,
      outputName,
      overwrite,
      outputFormat,
    } = args as {
      action?: string;
      htmlPath?: string;
      htmlReport?: unknown;
      outputDir?: string;
      outputName?: string;
      overwrite?: unknown;
      outputFormat?: 'single-html' | 'html-and-external-assets';
    };
    if (
      action !== 'split' &&
      action !== 'to-markdown' &&
      action !== 'merge-html' &&
      action !== 'export'
    ) {
      throw new Error(
        `report-tool: unsupported --action value "${action}". Currently supported: split, to-markdown, merge-html, export`,
      );
    }

    if (action === 'merge-html') {
      const paths = normalizeHtmlReportArg(htmlReport);
      if (!paths || paths.length === 0) {
        throw new Error(
          'report-tool: --htmlReport is required for action "merge-html". Repeat --htmlReport for each report (e.g. --htmlReport ./a/index.html --htmlReport ./b.html).',
        );
      }

      const overwriteFlag =
        overwrite === true || overwrite === 'true' || overwrite === '1';

      const result = await mergeReportFilesAsync({
        htmlPaths: paths,
        outputDir,
        outputName,
        outputFormat,
        overwrite: overwriteFlag,
      });

      return {
        isError: false,
        content: [
          {
            type: 'text',
            text: `Merged ${paths.length} report(s) into ${result.mergedReportPath}`,
          },
        ],
      };
    }

    if (!htmlPath) {
      throw new Error('report-tool: --htmlPath is required');
    }

    if (!outputDir) {
      throw new Error('report-tool: --outputDir is required');
    }

    if (action === 'export') {
      const input = resolveReportHtmlPath(htmlPath);
      const name =
        outputName ??
        (path.basename(input) === 'index.html'
          ? path.basename(path.dirname(input))
          : path.basename(input, '.html'));
      const reportPath = await exportReportArtifact({
        reportPath: input,
        outputDir,
        reportFileName: name,
        outputFormat,
        overwrite:
          overwrite === true || overwrite === 'true' || overwrite === '1',
      });
      return {
        isError: false,
        content: [{ type: 'text', text: `Report exported to ${reportPath}` }],
      };
    }

    if (action === 'to-markdown') {
      const result = await reportFileToMarkdown({
        htmlPath,
        outputDir,
      });
      return {
        isError: false,
        content: [
          {
            type: 'text',
            text: `Markdown export completed. Generated ${result.markdownFiles.length} markdown file(s) and ${result.screenshotFiles.length} screenshot(s). Output path: ${outputDir}`,
          },
        ],
      };
    }

    const result = await splitReportHtmlByExecutionAsync({
      htmlPath: resolveReportHtmlPath(htmlPath),
      outputDir,
    });

    return {
      isError: false,
      content: [
        {
          type: 'text',
          text: `Report split completed. Generated ${result.executionJsonFiles.length} execution JSON files and ${result.screenshotFiles.length} screenshots. Output path: ${outputDir}`,
        },
      ],
    };
  },
};

export function createReportCliCommands(): ReportCliCommandEntry[] {
  return [
    {
      name: 'report-tool',
      def: reportCommandDefinition,
    },
  ];
}
