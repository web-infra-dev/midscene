import type { InputPrimitives, SwipeInputMode } from './index';

/** Canonical names and groups. Swipe is routed by the explicit input mode. */
export const inputPrimitiveGroups = {
  tap: 'pointer',
  doubleClick: 'pointer',
  rightClick: 'pointer',
  middleClick: 'pointer',
  hover: 'pointer',
  longPress: 'pointer',
  dragAndDrop: 'pointer',
  swipe: 'touch',
  pinch: 'touch',
  typeText: 'keyboard',
  keyboardPress: 'keyboard',
  clearInput: 'keyboard',
  cursorMove: 'keyboard',
  scroll: 'scroll',
  backButton: 'system',
  homeButton: 'system',
  recentAppsButton: 'system',
} as const satisfies Record<keyof AllPrimitives, keyof InputPrimitives>;
export type InputPrimitiveName = keyof typeof inputPrimitiveGroups;
export const inputPrimitiveNames = Object.keys(
  inputPrimitiveGroups,
) as InputPrimitiveName[];
type AllPrimitives = NonNullable<InputPrimitives['pointer']> &
  NonNullable<InputPrimitives['touch']> &
  NonNullable<InputPrimitives['keyboard']> &
  NonNullable<InputPrimitives['scroll']> &
  NonNullable<InputPrimitives['system']>;
export type InputPrimitiveMap = Partial<AllPrimitives>;

/** Validate a flat transport surface and restore the core capability groups. */
export function inputPrimitivesFromMap(
  map: InputPrimitiveMap,
  options: { pointerType?: SwipeInputMode } = {},
): InputPrimitives {
  const has = (name: InputPrimitiveName) => typeof map[name] === 'function';
  for (const [name, value] of Object.entries(map)) {
    if (!Object.hasOwn(inputPrimitiveGroups, name))
      throw new Error(`Unknown input primitive "${name}"`);
    if (value !== undefined && typeof value !== 'function')
      throw new Error(`${name} must be a function`);
  }
  const pointer = inputPrimitiveNames.filter(
    (name) => inputPrimitiveGroups[name] === 'pointer' && name !== 'tap',
  );
  if (!has('tap') && pointer.some(has))
    throw new Error(`${pointer.filter(has).join(', ')} require tap`);
  if (has('swipe') && !['touch', 'mouse'].includes(options.pointerType ?? ''))
    throw new Error(
      'pointerType ("touch" or "mouse") is required when swipe is provided',
    );
  if (has('swipe') && options.pointerType === 'mouse' && !has('tap'))
    throw new Error('a mouse swipe requires tap');
  if (has('pinch') && !(has('swipe') && options.pointerType === 'touch'))
    throw new Error('pinch requires swipe with pointerType "touch"');
  const keyboard = ['typeText', 'keyboardPress', 'clearInput'] as const;
  if ([...keyboard, 'cursorMove' as const].some(has) && !keyboard.every(has))
    throw new Error(
      'typeText, keyboardPress and clearInput must be provided together',
    );
  const groups: Record<string, Record<string, unknown>> = {};
  for (const name of inputPrimitiveNames) {
    if (!has(name)) continue;
    const group =
      name === 'swipe' && options.pointerType === 'mouse'
        ? 'pointer'
        : inputPrimitiveGroups[name];
    groups[group] ??= {};
    groups[group][name] = map[name];
  }
  return groups as InputPrimitives;
}

/** Flatten capabilities, retaining method receivers and preferring touch swipe. */
export function inputPrimitiveMapOf(input: InputPrimitives): InputPrimitiveMap {
  const map: Record<string, unknown> = {};
  for (const name of inputPrimitiveNames) {
    const group =
      name === 'swipe'
        ? input.touch?.swipe
          ? input.touch
          : input.pointer
        : input[inputPrimitiveGroups[name]];
    const fn = (group as Record<string, unknown> | undefined)?.[name];
    if (typeof fn === 'function') map[name] = fn.bind(group);
  }
  return map as InputPrimitiveMap;
}
