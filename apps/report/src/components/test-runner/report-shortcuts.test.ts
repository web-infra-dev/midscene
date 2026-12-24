import { describe, expect, it } from '@rstest/core';
import { getReportShortcut } from './report-shortcuts';

const key = (key: string, overrides = {}) => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  defaultPrevented: false,
  ...overrides,
});
describe('report keyboard navigation', () => {
  it('maps case, step and back navigation consistently (previous then next)', () => {
    for (const [input, action] of Object.entries({
      j: 'case-previous',
      k: 'case-next',
      ArrowUp: 'step-previous',
      ArrowDown: 'step-next',
      Escape: 'back',
    })) {
      expect(getReportShortcut(key(input), false)).toBe(action);
    }
    expect(getReportShortcut(key('['), false)).toBeUndefined();
    expect(getReportShortcut(key(']'), false)).toBeUndefined();
  });
  it('leaves editing, composition, modifiers and consumed events alone', () => {
    expect(getReportShortcut(key('j'), true)).toBeUndefined();
    for (const modifier of [
      'altKey',
      'ctrlKey',
      'metaKey',
      'shiftKey',
      'isComposing',
      'defaultPrevented',
    ]) {
      expect(
        getReportShortcut(key('j', { [modifier]: true }), false),
      ).toBeUndefined();
    }
    expect(getReportShortcut(key('a'), false)).toBeUndefined();
  });
});
