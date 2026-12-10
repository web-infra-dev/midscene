import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { imageInfoOfBase64 } from '@midscene/shared/img';
import { getDebug } from '@midscene/shared/logger';
import type { CDPSession, Dialog, Frame, Page } from 'playwright';
import { buildRecordingBrief } from './brief';
import { domProbeSource } from './probe';
import {
  TRACE_VERSION,
  type Trace,
  type TraceEvent,
  type TraceMeta,
} from './trace';
import { writeJsonFile } from './trace-io';

const warn = getDebug('web:recorder', { console: true });

export interface WebRecorderOptions {
  captureAncestors?: boolean;
  /** Called when all recorded pages close, excluding unrelated context tabs. */
  onPagesClosed?: () => void;
  /** Time budget for locator generation per sampling point. */
  budgetMs?: number;
  /** Soft limit for recent frame references; sampled evidence is retained. */
  maxFrames?: number;
  /** Opt-in automatic answers. By default, leave dialogs for the browser user. */
  onDialog?: (dialog: { type: string; message: string }) => Promise<{
    accept: boolean;
    text?: string;
  }>;
}

interface FrameRef {
  page: Page;
  id: string;
  at: number;
  hasCaptureTimestamp?: boolean;
  screencast?: NonNullable<TraceMeta['frameMeta']>[string]['screencast'];
}

/** Browser events with recorder-only frame metadata. */
type ProbeEvent = TraceEvent & {
  frame?: boolean;
  probeStartedAt?: number;
  settle?: boolean;
};

/**
 * Records trusted user input on a real page. The user drives the page directly;
 * nothing is dispatched on their behalf. Only sampled moments carry target,
 * state and frame references.
 */
export class WebRecorder {
  private readonly events: TraceEvent[] = [];
  private directory?: string;
  private failure?: unknown;
  private readonly recordingId = randomUUID();
  private readonly pageIds = new Map<Page, string>();

  private pageId(page: Page) {
    let id = this.pageIds.get(page);
    if (!id) {
      id = `p${this.pageIds.size + 1}`;
      this.pageIds.set(page, id);
    }
    return id;
  }

  private push(event: TraceEvent, page: Page = this.page) {
    event.pageId ??= this.pageId(page);
    this.events.push(event);
    if (this.directory) {
      try {
        appendFileSync(
          join(this.directory, 'events.jsonl'),
          `${JSON.stringify(event)}\n`,
        );
      } catch (error) {
        this.failure ??= error;
      }
    }
  }
  private readonly eventPages = new Map<string, Page>();
  private readonly frames: FrameRef[] = [];
  private readonly keep = new Set<string>();
  private latest?: FrameRef;
  private frameSequence = 0;
  private readonly cdps: CDPSession[] = [];
  private readonly pages = new Set<Page>();
  private readonly instrumentation: Array<{ dispose(): Promise<void> }> = [];
  private readonly pendingPages: Promise<void>[] = [];
  private readonly pendingDialogs = new Map<Page, string>();
  private stopped = false;
  private finishing?: Promise<string>;
  private started = false;
  private readonly key = `__midsceneRecorder_${randomUUID().replace(/-/g, '')}`;
  private readonly binding =
    `__midsceneRecorderSend_${randomUUID().replace(/-/g, '')}`;
  private startScreen = '';
  private startSize: [number, number] = [0, 0];
  private startedAt = '';
  private readonly actionPages = new Set<Page>();
  private activeAt = 0;
  private readonly listeners: Array<() => void> = [];

  constructor(
    private page: Page,
    private readonly options: WebRecorderOptions = {},
  ) {}

  async start(directory: string) {
    if (this.directory || this.stopped)
      throw new Error('Recorder can only be started once');
    await this.checkInstrumentationSupport();
    const root = resolve(directory);
    mkdirSync(dirname(root), { recursive: true });
    mkdirSync(root); // Exclusive creation: never overwrite source evidence.
    this.directory = root;
    mkdirSync(join(root, 'frames'));
    writeFileSync(join(root, 'events.jsonl'), '');
    writeJsonFile(join(root, 'trace.json'), {
      version: TRACE_VERSION,
      id: this.recordingId,
      platform: 'web',
      capture: 'native',
      status: 'incomplete',
      startedAt: new Date().toISOString(),
      start: { screen: this.page.url(), size: [0, 0] },
      collector: '@midscene/web/recorder',
      frames: {},
      frameMeta: {},
      limitations: [
        'Only top-level documents are instrumented',
        'Frame coordinate mapping is unavailable',
      ],
    });
    try {
      await this.startCapture();
      this.started = true;
    } catch (error) {
      await this.abort(error);
      throw error;
    }
  }

  private removable(handle: unknown): { dispose(): Promise<void> } {
    if (
      !handle ||
      typeof (handle as { dispose?: unknown }).dispose !== 'function'
    ) {
      throw new Error(
        'Web recording requires Playwright >= 1.65 with removable exposeBinding/addInitScript handles. Upgrade with: pnpm add playwright@^1.65.0',
      );
    }
    return handle as { dispose(): Promise<void> };
  }

  /** Probe a disposable blank page first: older versions must not alter the user's tab. */
  private async checkInstrumentationSupport() {
    const context = this.page.context();
    const browser = context.browser();
    const scratch = await (browser ? browser.newPage() : context.newPage());
    try {
      await this.removable(
        await scratch.exposeBinding(this.binding, () => undefined),
      ).dispose();
      await this.removable(await scratch.addInitScript('void 0')).dispose();
    } finally {
      await scratch.close().catch(() => undefined);
    }
  }

  /** Preserve failure evidence and remove instrumentation without masking the cause. */
  async abort(error: unknown) {
    this.failure ??= error;
    if (this.directory) {
      try {
        writeJsonFile(join(this.directory, 'failure.json'), {
          error: String(this.failure),
        });
      } catch {
        /* The original failure remains authoritative if the output filesystem fails. */
      }
    }
    await this.dispose().catch(() => undefined);
  }

  private async startCapture() {
    const viewport =
      this.page.viewportSize() ??
      (await this.page.evaluate(
        /* istanbul ignore next -- browser realm has no host coverage counters */
        () => ({ width: innerWidth, height: innerHeight }),
      ));
    this.startSize = [viewport.width, viewport.height];
    this.startScreen = this.page.url();
    this.startedAt = new Date().toISOString();
    const probe = domProbeSource({
      captureAncestors: this.options.captureAncestors,
      binding: this.binding,
      key: this.key,
      budgetMs: this.options.budgetMs ?? 8,
      dwellMs: 300,
      scrollSettleMs: 150,
      effectWindowMs: 500,
    });
    const instrument = async (page: Page) => {
      // A real browser context may contain unrelated, signed-in tabs.
      this.instrumentation.push(
        this.removable(
          await page.exposeBinding(
            this.binding,
            (source, batch: ProbeEvent[]) => {
              if (source.frame === page.mainFrame()) this.receive(batch, page);
            },
          ),
        ),
      );
      this.instrumentation.push(
        this.removable(await page.addInitScript(probe)),
      );
      await page.evaluate(probe);
      await this.startFrames(page);
    };
    // A listener prevents Playwright's default dismissal. The native dialog
    // stays open until the browser user answers, unless automation is opted in.
    const handleDialog = (dialog: Dialog) => {
      const handler = this.options.onDialog;
      if (!handler) return;
      const pending = (async () => {
        const answer = await handler({
          type: dialog.type(),
          message: dialog.message(),
        });
        if (answer.accept) await dialog.accept(answer.text);
        else await dialog.dismiss();
      })();
      this.pendingPages.push(pending);
      void pending.catch(() => undefined);
    };
    // No file chooser listener: registering one would suppress the native picker.
    // The probe records the chosen file names from the input's change event.
    const attach = (page: Page, opener?: Page) => {
      if (this.pages.has(page)) return;
      this.pages.add(page);
      const onNavigated = (frame: Frame) => {
        if (frame.parentFrame() || this.stopped) return;
        this.recordScreen(frame.url(), 'navigation', page);
      };
      const onDialog = handleDialog;
      const onPopup = (popup: Page) => {
        this.activate(popup, Date.now());
        attach(popup, page);
        const ready = instrument(popup).catch((error) => {
          // Chromium can close a popup before its probe or screencast has attached.
          if (!popup.isClosed()) throw error;
        });
        this.pendingPages.push(ready);
        // Keep setup errors available to stop() without an unhandled rejection.
        void ready.catch(() => undefined);
        this.recordScreen(
          popup.url() || 'about:blank',
          'newWindow',
          popup,
          page,
        );
      };
      const onClose = () => {
        this.pendingDialogs.delete(page);
        if (this.page === page) {
          const next =
            opener && !opener.isClosed()
              ? opener
              : [...this.pages].findLast((candidate) => !candidate.isClosed());
          if (next) this.activate(next, Date.now());
        }
        this.recordScreen(page.url(), 'closed', page);
        if ([...this.pages].every((candidate) => candidate.isClosed()))
          this.options.onPagesClosed?.();
      };
      page.on('framenavigated', onNavigated);
      page.on('dialog', onDialog);
      page.on('popup', onPopup);
      const onCrash = () => {
        this.failure ??= new Error('Recorded page crashed');
      };
      page.on('crash', onCrash);
      page.on('close', onClose);
      this.listeners.push(
        () => page.off('framenavigated', onNavigated),
        () => page.off('dialog', onDialog),
        () => page.off('popup', onPopup),
        () => page.off('close', onClose),
        () => page.off('crash', onCrash),
      );
    };
    attach(this.page);
    await instrument(this.page);
  }

  private id() {
    return `h${this.events.length + 1}-${Math.random().toString(36).slice(2, 6)}`;
  }

  /** Screencast frames are kept as references; only referenced frames survive. */
  private async startFrames(page: Page) {
    try {
      const cdp = await page.context().newCDPSession(page);
      this.cdps.push(cdp);
      let dialog:
        | Omit<Extract<TraceEvent, { type: 'dialog' }>, 'accept'>
        | undefined;
      cdp.on('Page.javascriptDialogOpening', (event) => {
        this.pendingDialogs.set(page, event.type);
        if (this.finishing) this.warnPendingDialogs();
        dialog = {
          type: 'dialog',
          id: this.id(),
          t: Date.now(),
          dialog: event.type,
          message: event.message.slice(0, 500),
          handling: this.options.onDialog ? 'callback' : 'browser',
          pageId: this.pageId(page),
        };
      });
      cdp.on('Page.javascriptDialogClosed', (event) => {
        this.pendingDialogs.delete(page);
        if (!dialog || this.stopped) return;
        this.push({
          ...dialog,
          accept: event.result,
          ...(dialog.dialog === 'prompt' ? { text: event.userInput } : {}),
        });
        dialog = undefined;
        void this.note(page, 'dialog');
      });
      await cdp.send('Page.enable');
      let firstFrame!: () => void;
      const ready = new Promise<void>((resolve) => {
        firstFrame = resolve;
      });
      cdp.on('Page.screencastFrame', (frame) => {
        const { timestamp } = frame.metadata;
        const ref = {
          page,
          id: `f${++this.frameSequence}`,
          at: timestamp === undefined ? Date.now() : timestamp * 1000,
          hasCaptureTimestamp: timestamp !== undefined,
          screencast: { ...frame.metadata },
        };
        this.latest = ref;
        this.frames.push(ref);
        try {
          writeFileSync(
            join(this.directory!, `frames/${ref.id}.jpg`),
            frame.data,
            'base64',
          );
        } catch (error) {
          this.failure ??= error;
        }
        firstFrame();
        this.trimFrames();
        void cdp
          .send('Page.screencastFrameAck', { sessionId: frame.sessionId })
          .catch(() => undefined);
      });
      await cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 70,
        everyNthFrame: 1,
      });
      // A static page may produce no further frame until the first user input.
      await Promise.race([ready, new Promise((done) => setTimeout(done, 500))]);
    } catch {
      throw new Error('Web recording requires Chromium screencast support');
    }
  }

  private trimFrames() {
    const max = this.options.maxFrames ?? 600;
    // Drop unreferenced frames older than two seconds; screencast only emits on change.
    const cutoff = Date.now() - 2000;
    for (
      let index = 0;
      index < this.frames.length && this.frames.length > 8;
    ) {
      const frame = this.frames[index];
      if (
        frame.at < cutoff &&
        !this.keep.has(frame.id) &&
        frame !== this.latest
      )
        this.evictFrame(index);
      else index++;
    }
    while (this.frames.length > max) {
      const index = this.frames.findIndex(
        (frame) => frame !== this.latest && !this.keep.has(frame.id),
      );
      if (index < 0) break;
      this.evictFrame(index);
    }
  }

  private evictFrame(index: number) {
    const [frame] = this.frames.splice(index, 1);
    try {
      unlinkSync(join(this.directory!, `frames/${frame.id}.jpg`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.failure ??= error;
    }
  }

  /** Latest frame at or before a timestamp: the UI the user acted on. */
  private frameBefore(at: number, page: Page, probeStartedAt?: number) {
    const frame = this.frames.findLast(
      (item) =>
        item.at <= at &&
        item.page === page &&
        (probeStartedAt === undefined ||
          (item.hasCaptureTimestamp && item.at >= probeStartedAt)),
    );
    if (!frame) return undefined;
    this.keep.add(frame.id);
    return frame.id;
  }

  private receive(batch: ProbeEvent[], page: Page) {
    if (this.stopped) return;
    for (const raw of batch) this.accept(raw, page);
  }

  private accept(raw: ProbeEvent, page: Page) {
    const { frame, probeStartedAt, settle, ...traced } = raw;
    // The browser may deliver the input before a frame from the new
    // document. Keep the action even when its pre-action image is unavailable.
    if (frame && probeStartedAt !== undefined)
      traced.before = this.frameBefore(traced.t, page, probeStartedAt);
    if (
      (traced.type === 'pointer' && traced.phase === 'down') ||
      traced.type === 'key'
    ) {
      this.actionPages.add(page);
      this.activate(page, traced.t);
    }
    if (settle && traced.type === 'effect') {
      // Pin the image at effect close while the short screencast buffer is live.
      // stop() bounds it against subsequent inputs, including batched probe events.
      traced.after = this.frameBefore(traced.t, page);
    }
    this.push(traced, page);
    this.eventPages.set(traced.id, page);
  }

  private activate(page: Page, at: number) {
    if (page.isClosed() || at < this.activeAt) return;
    this.page = page;
    this.activeAt = at;
  }

  private note(page: Page, kind: 'navigated' | 'dialog') {
    return page
      .evaluate(
        /* istanbul ignore next -- browser realm has no host coverage counters */
        ({ key, kind }) =>
          (window as never as Record<string, { note(kind: string): void }>)[
            key
          ]?.note(kind),
        { key: this.key, kind },
      )
      .catch(() => undefined);
  }

  private recordScreen(
    screen: string,
    reason: Extract<TraceEvent, { type: 'screen' }>['reason'],
    actionPage?: Page,
    opener?: Page,
  ) {
    if (actionPage && this.actionPages.has(actionPage))
      void this.note(actionPage, 'navigated');
    this.push(
      {
        type: 'screen',
        id: this.id(),
        t: Date.now(),
        screen,
        reason,
        ...(opener && { openerPageId: this.pageId(opener) }),
      },
      actionPage,
    );
  }

  /** Remove the recorder from its pages, leaving the caller's browser open. */
  async dispose() {
    if (this.stopped) return;
    this.stopped = true;
    for (const off of this.listeners) off();
    await Promise.allSettled(this.pendingPages);
    // Remove future-document hooks before clearing probes in current documents.
    await Promise.allSettled(
      this.instrumentation.map((handle) => handle.dispose()),
    );
    await Promise.allSettled([
      ...Array.from(this.pages, (page) =>
        page.evaluate(
          /* istanbul ignore next -- browser realm has no host coverage counters */
          (key) =>
            (window as never as Record<string, { dispose(): void }>)[
              key
            ]?.dispose(),
          this.key,
        ),
      ),
      ...this.cdps.map(async (cdp) => {
        await cdp.send('Page.stopScreencast').catch(() => undefined);
        await cdp.detach();
      }),
    ]);
  }

  private async captureEnd(): Promise<TraceMeta['end']> {
    while (!this.page.isClosed()) {
      const page = this.page;
      const at = Date.now();
      const screen = page.url();
      try {
        const documentStart = await page.evaluate('performance.timeOrigin');
        const data = await page.screenshot({ type: 'jpeg', quality: 80 });
        const currentDocumentStart = await page.evaluate(
          'performance.timeOrigin',
        );
        if (page.isClosed()) continue;
        if (page.url() !== screen || documentStart !== currentDocumentStart)
          throw new Error(
            'Navigation changed during final capture; finish recording after navigation settles',
          );
        if (this.page !== page) continue;
        const frame = `f${++this.frameSequence}`;
        try {
          writeFileSync(join(this.directory!, `frames/${frame}.jpg`), data);
        } catch (error) {
          this.failure ??= error;
          throw error;
        }
        this.frames.push({ page, id: frame, at });
        this.keep.add(frame);
        return { screen, frame, at };
      } catch (error) {
        if (!page.isClosed()) throw error;
      }
    }
    return undefined;
  }

  /** Stop recording and write the trace directory. Returns its path. */
  stop(): Promise<string> {
    if (!this.started)
      return Promise.reject(new Error('Recorder has not started'));
    this.finishing ??= this.finish().catch(async (error) => {
      await this.abort(error);
      throw error;
    });
    return this.finishing;
  }

  private connected() {
    return this.page.context().browser()?.isConnected() ?? false;
  }

  private warnPendingDialogs() {
    if (!this.connected() || !this.pendingDialogs.size) return;
    warn(
      `Recording stop is waiting for an open browser dialog (${[...new Set(this.pendingDialogs.values())].join(', ')}). Answer it in the browser to finish saving. The recorder will not answer it for you unless onDialog is configured.`,
    );
  }

  private async finish(): Promise<string> {
    if (this.stopped) throw new Error('Recorder already stopped');
    this.warnPendingDialogs();
    await Promise.all(this.pendingPages);
    if (this.connected()) {
      await Promise.all(
        [...this.pages]
          .filter((page) => !page.isClosed())
          .map(async (page) => {
            try {
              const drained = (await page.evaluate(
                /* istanbul ignore next -- browser realm has no host coverage counters */
                (key) =>
                  (window as never as Record<string, { drain(): unknown[] }>)[
                    key
                  ]?.drain() ?? [],
                this.key,
              )) as ProbeEvent[];
              for (const raw of drained) this.accept(raw, page);
            } catch (error) {
              if (this.connected() && !page.isClosed()) throw error;
            }
          }),
      );
    }
    await new Promise((done) => setTimeout(done, 200));
    let end: TraceMeta['end'];
    try {
      if (this.connected()) end = await this.captureEnd();
    } catch (error) {
      if (this.connected()) throw error;
    }
    await this.dispose();
    if (this.failure) throw this.failure;
    const termination = !this.connected()
      ? 'disconnected'
      : !end
        ? 'pages-closed'
        : 'requested';
    const last =
      !end && this.frames.findLast((frame) => frame.page === this.page);
    const lastObserved = last
      ? { frame: last.id, pageId: this.pageId(last.page), at: last.at }
      : undefined;
    const root = this.directory!;
    const frames: Record<string, string> = {};
    const frameTimes: Record<string, number> = {};
    const frameMeta: NonNullable<TraceMeta['frameMeta']> = {};
    const events = this.events.sort((a, b) => a.t - b.t);
    const effects = new Map(
      events.flatMap((event) =>
        event.type === 'effect' ? [[event.of, event] as const] : [],
      ),
    );
    let nextInput = Number.POSITIVE_INFINITY;
    for (const event of [...events].reverse()) {
      if (
        event.type === 'effect' ||
        event.type === 'screen' ||
        event.type === 'dialog' ||
        event.type === 'move' ||
        (event.type === 'pointer' && event.phase === 'up') ||
        (event.type === 'edit' && event.phase === 'end')
      )
        continue;
      const effect = effects.get(event.id);
      if (effect) {
        const frame = this.frames.findLast(
          (item) =>
            item.page === this.eventPages.get(event.id) &&
            item.at > event.t &&
            item.at <= effect.t &&
            item.at < nextInput,
        );
        effect.after = frame?.id;
      }
      nextInput = event.t;
    }
    // During collection `keep` pins candidate frames through eviction. An
    // effect's final selection can replace a pinned candidate, so publish
    // only frames still referenced by the finished trace.
    const referenced = new Set(
      events.flatMap((event) => [
        event.before,
        event.type === 'effect' ? event.after : undefined,
      ]),
    );
    if (end) referenced.add(end.frame);
    if (lastObserved) referenced.add(lastObserved.frame);
    for (const frame of this.frames) {
      if (!referenced.has(frame.id)) continue;
      const path = `frames/${frame.id}.jpg`;

      frames[frame.id] = path;
      frameTimes[frame.id] = frame.at;
      const info = await imageInfoOfBase64(
        readFileSync(join(root, path)).toString('base64'),
      );
      frameMeta[frame.id] = {
        pageId: this.pageId(frame.page),
        at: frame.at,
        width: info.width,
        height: info.height,
        coordinateMapping: 'unknown',
        ...(frame.screencast && { screencast: frame.screencast }),
      };
    }
    const trace: Trace = {
      meta: {
        version: TRACE_VERSION,
        id: this.recordingId,
        status: 'complete',
        termination,
        ...(lastObserved && { lastObserved }),
        platform: 'web',
        capture: 'native',
        start: { screen: this.startScreen, size: this.startSize },
        startedAt: this.startedAt,
        collector: '@midscene/web/recorder',
        frameMeta,
        limitations: [
          'Only top-level documents are instrumented',
          'Frame coordinate mapping is unavailable',
          ...(!end
            ? [
                termination === 'disconnected'
                  ? 'Browser connection lost before final capture; cause unknown. Buffered input may be missing.'
                  : 'Recorded pages closed before final capture. Buffered input may be missing.',
              ]
            : []),
        ],
        ...(end && { end }),
        frameTimes,
      },
      events,
      frames,
    };

    writeFileSync(
      join(root, 'events.jsonl'),
      `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    );
    writeFileSync(join(root, 'brief.md'), buildRecordingBrief(trace));
    for (const file of readdirSync(join(root, 'frames'))) {
      if (!referenced.has(file.replace(/\.jpg$/, '')))
        unlinkSync(join(root, 'frames', file));
    }
    writeJsonFile(join(root, 'trace.json'), { ...trace.meta, frames });
    return root;
  }
}
