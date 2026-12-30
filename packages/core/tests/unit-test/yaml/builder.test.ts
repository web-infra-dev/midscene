import { buildYaml } from '@/yaml/builder';
import { describe, expect, test } from '@rstest/core';

describe('utils', () => {
  test('build yaml', () => {
    const yaml = buildYaml({ url: 'https://www.example.com' }, []);
    expect(yaml).toMatchSnapshot();
  });
});
