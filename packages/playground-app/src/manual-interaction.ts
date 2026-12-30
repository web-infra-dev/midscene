export type ManualDragActionType = 'Swipe' | 'DragAndDrop';

export function buildManualDragInteractPayload(
  actionType: ManualDragActionType,
  start: { x: number; y: number },
  end: { x: number; y: number },
  duration: number,
) {
  const basePayload = {
    actionType,
    x: start.x,
    y: start.y,
    endX: end.x,
    endY: end.y,
  };

  if (actionType === 'DragAndDrop') {
    return basePayload;
  }

  return {
    ...basePayload,
    duration,
  };
}

export function buildManualScrollInteractPayload(
  point: { x: number; y: number },
  delta: { deltaX: number; deltaY: number },
) {
  const absX = Math.abs(delta.deltaX);
  const absY = Math.abs(delta.deltaY);
  let direction: 'up' | 'down' | 'left' | 'right' = 'left';
  let rawDistance = absX;

  if (absY >= absX && delta.deltaY >= 0) {
    rawDistance = absY;
    direction = 'down';
  } else if (absY >= absX) {
    rawDistance = absY;
    direction = 'up';
  } else if (delta.deltaX >= 0) {
    direction = 'right';
  }

  return {
    actionType: 'Scroll',
    x: point.x,
    y: point.y,
    scrollType: 'singleAction',
    direction,
    distance: Math.max(1, Math.round(rawDistance)),
  };
}
