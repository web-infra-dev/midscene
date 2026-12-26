/**
 * @rstest-environment jsdom
 */
import { expect, it, rs } from '@rstest/core';
import { elementRect } from '../../src/extractor/util';
import { extractTreeNode } from '../../src/extractor/web-extractor';

it('extracts transparent inputs without requiring browser visibility APIs', () => {
  const input = document.createElement('input');
  input.style.opacity = '0';
  Object.defineProperty(input, 'checkVisibility', { value: undefined });
  rs.spyOn(input, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(10, 20, 30, 40),
  );

  expect(elementRect(input, window, document, 2)).toMatchObject({
    left: 20,
    top: 40,
    width: 60,
    height: 80,
  });
});

it('skips layout under display:none but descends through boxless wrappers', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<section hidden><div><input></div></section><section style="display: contents"><input></section><input>';
  const [hidden, nested, sibling] = Array.from(root.querySelectorAll('input'));
  const hiddenRect = rs.spyOn(hidden, 'getBoundingClientRect');
  const nestedRect = rs.spyOn(nested, 'getBoundingClientRect');
  const siblingRect = rs.spyOn(sibling, 'getBoundingClientRect');

  extractTreeNode(root);

  expect(hiddenRect).not.toHaveBeenCalled();
  expect(nestedRect).toHaveBeenCalled();
  expect(siblingRect).toHaveBeenCalled();
});
