import { expect, it } from '@rstest/core';
import { preferredPath } from '../theme/locale-preference';

it('checks the browser language on every visit without a manual preference', () => {
  for (let visit = 0; visit < 2; visit++) {
    expect(preferredPath('/', null, 'zh-CN')).toBe('/zh/');
    expect(preferredPath('/zh/', null, 'en-US')).toBe('/');
  }
  expect(preferredPath('/', null, 'fr-FR')).toBeUndefined();
  expect(preferredPath('/zh', 'invalid', 'en')).toBe('/');
});

it('gives manual choices priority in either direction, including on document links', () => {
  expect(preferredPath('/zh/basics', 'en', 'zh-CN')).toBe('/basics');
  expect(preferredPath('/basics', 'zh', 'en-US')).toBe('/zh/basics');
  expect(preferredPath('/', 'en', 'zh-CN')).toBeUndefined();
  expect(preferredPath('/zh/', 'zh', 'en-US')).toBeUndefined();
});
