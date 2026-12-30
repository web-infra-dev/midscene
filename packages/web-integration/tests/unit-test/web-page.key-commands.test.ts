import { getKeyCommands } from '@/web-page';
import { describe, expect, it } from '@rstest/core';

describe('getKeyCommands', () => {
  it('should return a single key without command when no meta or control key is provided', () => {
    const result = getKeyCommands('a');
    expect(result).toEqual([{ key: 'A' }]);
  });

  it('should work with array input without meta key', () => {
    const result = getKeyCommands(['b', 'd']);
    expect(result).toEqual([{ key: 'B' }, { key: 'D' }]);
  });

  it('should attach "SelectAll" command when "Meta" is present with key "a"', () => {
    const result = getKeyCommands(['Meta', 'a', 'b']);
    expect(result).toEqual([
      { key: 'Meta' },
      { key: 'A', command: 'SelectAll' },
      { key: 'B' },
    ]);
  });

  it('should attach "Copy" command when "Control" is present with key "c"', () => {
    const result = getKeyCommands(['Control', 'c', 'x']);
    expect(result).toEqual([
      { key: 'Control' },
      { key: 'C', command: 'Copy' },
      { key: 'X' },
    ]);
  });

  it('should attach proper commands for uppercase letters when "Meta" is present', () => {
    const result = getKeyCommands(['Meta', 'A', 'C', 'V']);
    expect(result).toEqual([
      { key: 'Meta' },
      { key: 'A', command: 'SelectAll' },
      { key: 'C', command: 'Copy' },
      { key: 'V', command: 'Paste' },
    ]);
  });

  it('should support ctrl+a combination string', () => {
    const result = getKeyCommands('Ctrl+A');
    if (process.platform === 'darwin') {
      expect(result).toEqual([
        { key: 'Meta' },
        { key: 'A', command: 'SelectAll' },
      ]);
    } else {
      expect(result).toEqual([
        { key: 'Control' },
        { key: 'A', command: 'SelectAll' },
      ]);
    }
  });

  it('should support ctrl + a combination with spaces', () => {
    const result = getKeyCommands('Ctrl + A');
    if (process.platform === 'darwin') {
      expect(result).toEqual([
        { key: 'Meta' },
        { key: 'A', command: 'SelectAll' },
      ]);
    } else {
      expect(result).toEqual([
        { key: 'Control' },
        { key: 'A', command: 'SelectAll' },
      ]);
    }
  });
});
