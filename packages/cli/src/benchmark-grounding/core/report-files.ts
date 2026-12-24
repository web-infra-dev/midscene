import { createHash } from 'node:crypto';

const reportFilenames = {
  index: /^index-[a-f0-9]{64}\.html$/,
  brief: /^brief-[a-f0-9]{64}\.html$/,
  metrics: /^metrics-[a-f0-9]{64}\.json$/,
};

type ReportFile = keyof typeof reportFilenames;

export function reportFilename(file: ReportFile, content: string): string {
  const hash = createHash('sha256').update(content, 'utf8').digest('hex');
  const extension = file === 'metrics' ? 'json' : 'html';
  return `${file}-${hash}.${extension}`;
}

export function isReportFilename(file: ReportFile, filename: string): boolean {
  return reportFilenames[file].test(filename);
}

export function findReportIndex(
  entries: readonly string[],
): string | undefined {
  const filenames = entries.filter((entry) => isReportFilename('index', entry));
  if (filenames.length > 1)
    throw new Error('Multiple full reports found. Specify the full HTML path.');
  return filenames[0];
}
