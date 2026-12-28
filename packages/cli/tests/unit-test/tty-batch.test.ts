import { join } from 'node:path';
import { runYamlBatch } from '@/yaml-batch-executor';
import { expect, it, rs } from '@rstest/core';

rs.mock('restore-cursor', () => ({ default: rs.fn() }));
rs.mock('@/printer', () => ({
  isTTY: true,
  spinnerInterval: 80,
  contextTaskListSummary: () => 'batch progress',
}));
rs.mock('@/create-yaml-player', () => ({
  createYamlPlayer: async () => ({
    status: 'done',
    taskStatusList: [],
    run: async () => {
      process.stdout.write('player log');
      rs.advanceTimersByTime(80);
    },
  }),
}));

it('renders once per tick and leaves no redraws while the window stays open', async () => {
  rs.useFakeTimers();
  const stdout = rs.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = process.stderr.write;
  try {
    await runYamlBatch(
      {
        files: [
          join(__dirname, '../multi_yaml_ios_scripts/ios-without-launch.yaml'),
        ],
        concurrent: 1,
        continueOnError: false,
        shareBrowserContext: false,
        headed: true,
        keepWindow: true,
        summary: 'summary.json',
        dotenvOverride: false,
        dotenvDebug: false,
      },
      { generateSummary: false, printExecutionPlan: false },
    );
    expect(process.stdout.write).toBe(stdout);
    expect(process.stderr.write).toBe(stderr);
    const text = stdout.mock.calls.map(([chunk]) => chunk).join('');
    expect(text).toContain('player log');
    expect(text.endsWith('\x1b[?25h')).toBe(true);
    stdout.mockClear();
    rs.advanceTimersByTime(800);
    expect(stdout).not.toHaveBeenCalled();
    // One live tick and one final flush on stop.
    expect(text.match(/batch progress/g)).toHaveLength(2);
  } finally {
    rs.useRealTimers();
    stdout.mockRestore();
  }
});
