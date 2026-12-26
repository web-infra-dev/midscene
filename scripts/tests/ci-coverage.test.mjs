import { readFileSync } from 'node:fs';
import { expect, it } from '@rstest/core';

const workflow = readFileSync(
  new URL('../../.github/workflows/ci.yml', import.meta.url),
  'utf8',
);
const [workspace, integration, main] = workflow
  .split(/^ {2}(?:unit-tests|integration|main):$/m)
  .slice(1);

it('covers new Nx test targets by default and keeps viewport tests on hosted Chrome', () => {
  const projects = workflow
    .match(/INTEGRATION_COVERAGE: '([^']+)'/)[1]
    .split(',');
  expect(projects).toContain('@midscene/web');
  const bounded = workspace.match(/--projects=(@[\w@,/-]+)/)[1];
  expect(bounded.split(',').sort()).toEqual([
    '@midscene/core',
    '@midscene/report',
  ]);
  for (const project of bounded.split(',')) {
    expect(projects).not.toContain(project);
  }
  expect(workspace).toContain(
    `--target=test --exclude="$INTEGRATION_COVERAGE,${bounded}"`,
  );
  expect(integration).toContain(
    '--target=test --projects="$INTEGRATION_COVERAGE"',
  );
  expect(integration).toContain('runs-on: ubuntu-22.04');
});

it('collects both coverage trees before publishing the combined report', () => {
  for (const [job, artifact] of [
    [workspace, 'coverage-workspace'],
    [integration, 'coverage-integration'],
  ]) {
    const output = `name: ${artifact}\n        path: coverage`;
    expect(job).toContain(output);
    expect(main.split('id: upload-coverage')[0]).toContain(output);
  }
  expect(main).toContain('node scripts/github-coverage-summary.js');
});
