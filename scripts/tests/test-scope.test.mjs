import { expect, it } from '@rstest/core';
import { ai, integration, selectTests, unit } from '../rstest-shared';

const groups = {
  unit,
  integration,
  ai,
  device: 'tests/e2e/**/*.test.ts',
  'ai:bridge': 'tests/ai/bridge/*.test.ts',
};
it('combines only local groups and allows unit-only packages', () => {
  expect(selectTests(groups, 'all-local').rstest).toEqual({
    include: [unit, integration],
  });
  expect(selectTests({ unit }, 'all-local').rstest).toEqual({
    include: [unit],
  });
});
it('selects exactly one named group and checks models only for live suites', () => {
  for (const [name, pattern] of Object.entries(groups)) {
    const suite = selectTests(groups, name);
    expect(suite.rstest.include).toEqual([pattern]);
    expect(suite.hasUnit).toBe(name === 'unit');
    expect(Boolean(suite.rstest.setupFiles)).toBe(
      ['ai', 'ai:bridge'].includes(name),
    );
  }
});
it('rejects typos and groups that a package does not provide', () => {
  for (const name of [
    '',
    'constructor',
    'integration',
    'device',
    'ai:unknown',
  ]) {
    expect(() => selectTests({ unit }, name)).toThrow('Unknown test scope');
  }
});
