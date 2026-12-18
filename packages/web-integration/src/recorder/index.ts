export { WebRecorder, type WebRecorderOptions } from './recorder';
export { readTrace } from './trace-io';
export { buildRecordingBrief } from './brief';
export type { Trace, TraceEvent, TraceMeta } from './trace';
export type {
  TargetSample,
  Locator,
  Fingerprint,
  StateSample,
  Effect,
} from './platform';

export { recoverTrace } from './recover';
