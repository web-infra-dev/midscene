export interface InFlightOperation<T> {
  current: Promise<T> | null;
}

export { runSingleFlight } from '@midscene/shared/utils';
