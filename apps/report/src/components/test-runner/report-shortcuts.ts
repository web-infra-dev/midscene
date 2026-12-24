export function getReportShortcut(
  event: Pick<
    KeyboardEvent,
    | 'key'
    | 'altKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'shiftKey'
    | 'isComposing'
    | 'defaultPrevented'
  >,
  editing: boolean,
) {
  if (
    editing ||
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  switch (event.key.toLowerCase()) {
    case 'j':
      return 'case-previous';
    case 'k':
      return 'case-next';
    case 'arrowup':
      return 'step-previous';
    case 'arrowdown':
      return 'step-next';
    case 'escape':
      return 'back';
  }
}
