import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDebug } from '@midscene/shared/logger';
import { Command } from 'commander';
import open from 'open';
import c from 'tinyrainbow';
import { type ReportBundle, createReport, stringifyReportData } from '../core';
import {
  findReportIndex,
  isReportFilename,
  reportFilename,
} from '../core/report-files';
import { formatDuration, printHeader, printResult, write } from './output';

const warn = getDebug('benchmark-grounding:cli', { console: true });

/** Report commands share the same publication and browser-opening behavior. */
export async function saveReport({
  report,
  directory,
  startedAt,
  openReport = true,
}: {
  report: ReportBundle;
  directory: string;
  startedAt: number;
  openReport?: boolean;
}) {
  const previous = await lstat(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    },
  );
  if (previous && !previous.isDirectory())
    throw new Error(`Report output must be a directory: ${directory}`);
  if (previous) {
    const entries = await readdir(directory);
    if (entries.length) {
      const index = findReportIndex(entries);
      const generatedReport =
        index &&
        (await readFile(path.join(directory, index), 'utf8')).includes(
          '"reportFormat":"static-v2"',
        );
      if (
        !generatedReport ||
        entries.some(
          (entry) =>
            entry !== index &&
            entry !== 'screenshots' &&
            entry !== '.DS_Store' &&
            !isReportFilename('brief', entry) &&
            !isReportFilename('metrics', entry),
        )
      )
        throw new Error(
          `Report output directory contains other files: ${directory}`,
        );
    }
  }

  const metrics = `${stringifyReportData(report.metrics)}\n`;
  const briefFilename = reportFilename('brief', report.briefHtml);
  const metricsFilename = reportFilename('metrics', metrics);
  await mkdir(path.dirname(directory), { recursive: true });
  const staging = await mkdtemp(
    path.join(path.dirname(directory), '.midscene-report-'),
  );
  const next = path.join(staging, 'next');
  const backup = path.join(staging, 'previous');
  let retainBackup = false;
  try {
    await mkdir(path.join(next, 'screenshots'), { recursive: true });
    for (const [relative, contents] of report.files) {
      await writeFile(path.join(next, relative), contents);
    }
    await writeFile(path.join(next, report.indexFilename), report.html);
    await writeFile(path.join(next, briefFilename), report.briefHtml);
    await writeFile(path.join(next, metricsFilename), metrics);
    if (previous) {
      await rename(directory, backup);
      retainBackup = true;
    }
    try {
      await rename(next, directory);
    } catch (error) {
      if (retainBackup) await rename(backup, directory);
      retainBackup = false;
      throw error;
    }
    retainBackup = false;
  } finally {
    if (!retainBackup) await rm(staging, { recursive: true, force: true });
  }

  const filename = path.join(directory, report.indexFilename);
  printResult(
    'PASS',
    `Report generated ${c.dim(`(${formatDuration(performance.now() - startedAt)})`)}`,
  );
  write(
    ` Folder: ${c.cyan(directory)}`,
    ` Report: ${c.cyan(filename)}`,
    `  Brief: ${c.cyan(path.join(directory, briefFilename))}`,
    `Metrics: ${c.cyan(path.join(directory, metricsFilename))}`,
    '',
  );
  if (openReport) {
    try {
      await open(pathToFileURL(filename).href);
    } catch {
      warn(`Could not open the browser. Open the report manually: ${filename}`);
    }
  }
}

export async function writeReport({
  runDirectory,
  output,
  openReport = true,
}: {
  runDirectory: string;
  output?: string;
  openReport?: boolean;
}) {
  const directory = path.resolve(runDirectory);
  write('', c.dim(' Generating static report...'));
  const startedAt = performance.now();
  const report = await createReport({ runDirectory: directory });
  await saveReport({
    report,
    directory: path.resolve(
      output ?? path.join(directory, `report-${report.evaluationId}`),
    ),
    startedAt,
    openReport,
  });
}

export function reportCommand() {
  return new Command('report')
    .description('Generate and open a static report from a saved run.')
    .argument(
      '<run-directory>',
      'Run directory containing snapshots and results.',
    )
    .option(
      '--output <directory>',
      'Report output directory (defaults to <run-directory>/report-<evaluationId>).',
    )
    .option('--no-open', 'Do not open a browser.')
    .action(async (runDirectory, options) => {
      printHeader('REPORT');
      await writeReport({
        runDirectory,
        output: options.output,
        openReport: options.open,
      });
    });
}
