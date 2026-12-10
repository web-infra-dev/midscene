import type { Effect, StateSample, TargetSample } from './platform';

export const TRACE_VERSION = 1 as const;

export interface TraceMeta {
  version: typeof TRACE_VERSION;
  id: string;
  platform: 'web';
  capture: 'native';
  start: { screen?: string; size: [number, number]; dpr?: number };
  startedAt: string;
  collector: string;
  status: 'complete' | 'incomplete';
  limitations: string[];
  /** Complete means finalized artifacts, not proof of complete business coverage. */
  termination?: 'requested' | 'pages-closed' | 'disconnected' | 'recovered';
  recovery?: { sourceId: string; failure: string };
  /** Last observed image, never a substitute for a stop snapshot. */
  lastObserved?: { frame: string; pageId: string; at: number };
  frameMeta?: Record<
    string,
    {
      pageId: string;
      at: number;
      width: number;
      height: number;
      coordinateMapping: 'unknown';
      /** Raw capture-time CDP metadata; not a validated CSS-to-image transform. */
      screencast?: {
        offsetTop: number;
        pageScaleFactor: number;
        deviceWidth: number;
        deviceHeight: number;
        scrollOffsetX: number;
        scrollOffsetY: number;
        timestamp?: number;
      };
    }
  >;

  /** Stop snapshot, available when a recorded page is still open. */
  end?: { screen: string; frame: string; at: number };
  /** Capture time for each retained screenshot, in the event clock. */
  frameTimes?: Record<string, number>;
}

/** Sampled facts attached to an event; only produced at sampling points. */
export interface EventSample {
  target?: TargetSample;
  state?: StateSample;
  /** Frame id captured before the event took effect. */
  before?: string;
  /** Pointer target is a descendant of the element revealed by this dwell event. */
  revealedBy?: string;
  /** Target became visible through this scroll or swipe event. */
}

interface Base extends EventSample {
  id: string;
  pageId?: string;
  /** Unix epoch milliseconds, browser performance.timeOrigin + performance.now(). */
  t: number;
}

export type TraceEvent =
  | (Base & {
      type: 'pointer';
      phase: 'down' | 'up';
      x: number;
      y: number;
      button?: 'left' | 'right' | 'middle';
      clickCount?: number;
    })
  /** Merged pointer path: start, dwell points and end only. */
  | (Base & { type: 'move'; path: Array<[number, number, number]> })
  /** The pointer rested and the UI changed while it rested. */
  | (Base & { type: 'dwell'; x: number; y: number; ms: number })
  | (Base & { type: 'key'; key: string; modifiers: string[] })
  | (Base & {
      type: 'edit';
      phase: 'start' | 'end';
      inputs?: number;
      externalMutations?: number;
    })
  | (Base & {
      type: 'scroll';
      x: number;
      y: number;
      /** Absent if the position before the scroll was not observed. */
      from?: [number, number];
      to: [number, number];
    })
  | (Base & { type: 'select'; value: string; label?: string })
  | (Base & {
      type: 'screen';
      screen: string;
      reason: 'navigation' | 'newWindow' | 'closed';
      openerPageId?: string;
    })
  | (Base & {
      type: 'dialog';
      dialog: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
      message: string;
      accept: boolean;
      /** Whether answers were delegated to a callback or left to the browser. */
      handling: 'browser' | 'callback';
      text?: string;
    })
  | (Base & { type: 'files'; files: string[] })
  /** Effect observed after the referenced event, and the frame once the UI settled. */
  | (Base & {
      type: 'effect';
      of: string;
      effect: Effect;
      after?: string;
      focusKey?: string;
    });

export type TraceEventType = TraceEvent['type'];

export interface Trace {
  meta: TraceMeta;
  events: TraceEvent[];
  /** Frame id → relative file path inside the trace directory. */
  frames: Record<string, string>;
}
