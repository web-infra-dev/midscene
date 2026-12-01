import {
  defineActionsFromInputPrimitives,
  inputPrimitiveMapOf,
  inputPrimitivesFromMap,
} from '@/device';
import { describe, expect, it, rs } from '@rstest/core';

const fn = async () => {};
describe('input primitive maps', () => {
  it('round trips all groups and preserves their receivers', async () => {
    const pointer = {
      tap: rs.fn(async function (this: unknown) {
        expect(this).toBe(pointer);
      }),
    };
    const map = inputPrimitiveMapOf({
      pointer,
      touch: { swipe: fn, pinch: fn },
      keyboard: { typeText: fn, keyboardPress: fn, clearInput: fn },
      scroll: { scroll: fn },
      system: { backButton: fn },
    });
    const input = inputPrimitivesFromMap(map, { pointerType: 'touch' });
    await input.pointer!.tap({ x: 1, y: 2 });
    expect(pointer.tap).toHaveBeenCalledTimes(1);
    expect(input.touch?.pinch).toBe(map.pinch);
    expect(input.system?.backButton).toBe(map.backButton);
    expect(input.keyboard?.clearInput).toBe(map.clearInput);
  });

  it('prefers touch when flattening and supports mouse swipe', () => {
    const touch = rs.fn(fn);
    const mouse = rs.fn(fn);
    const flat = inputPrimitiveMapOf({
      pointer: { tap: fn, swipe: mouse },
      touch: { swipe: touch },
    });
    flat.swipe!({ x: 0, y: 0 }, { x: 1, y: 1 });
    expect(touch).toHaveBeenCalledTimes(1);
    expect(mouse).not.toHaveBeenCalled();
    expect(
      inputPrimitivesFromMap(
        { tap: fn, swipe: mouse },
        { pointerType: 'mouse' },
      ).pointer?.swipe,
    ).toBe(mouse);
  });

  it.each([
    [{ hover: fn }, {}, /require tap/],
    [{ swipe: fn }, {}, /pointerType/],
    [{ swipe: fn }, { pointerType: 'mouse' }, /requires tap/],
    [{ pinch: fn }, { pointerType: 'touch' }, /pinch requires/],
    [{ cursorMove: fn }, {}, /provided together/],
    [{ typeText: fn, clearInput: fn }, {}, /provided together/],
    [{ unknown: fn }, {}, /Unknown/],
    [{ tap: 'invalid' }, {}, /must be a function/],
  ])('rejects invalid groups %j', (map, options, error) => {
    expect(() => inputPrimitivesFromMap(map as any, options as any)).toThrow(
      error as RegExp,
    );
  });

  it('supplies system defaults while preserving explicit overrides and opt out', async () => {
    const back = rs.fn(fn);
    const input = { system: { backButton: back, homeButton: fn } };
    const defaults = defineActionsFromInputPrimitives(input);
    expect(defaults.map((a) => a.name)).toEqual(['BackButton', 'HomeButton']);
    await defaults[0].call(undefined);
    expect(back).toHaveBeenCalledTimes(1);
    expect(
      defineActionsFromInputPrimitives(input, {
        systemActions: {
          backButton: { name: 'AndroidBack', description: 'Back' },
        },
      }).map((a) => a.name),
    ).toEqual(['AndroidBack']);
    expect(
      defineActionsFromInputPrimitives(input, { systemActions: {} }),
    ).toEqual([]);
  });
});
