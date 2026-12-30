import { fullTimeStrWithMilliseconds } from '@midscene/visualizer';

export const capturedAtText = (capturedAt?: number): string => {
  if (typeof capturedAt === 'number') {
    return `captured at ${fullTimeStrWithMilliseconds(capturedAt)}`;
  }
  return 'captured at unknown';
};
