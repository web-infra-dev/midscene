import http from 'node:http';
import https from 'node:https';
import type { Agent as PageAgent } from '@midscene/core/agent';
import { getDebug } from '@midscene/shared/logger';
import type { Request, Response } from 'express';
import {
  type InterfaceMjpegHub,
  createInterfaceMjpegHub,
  writeMjpegFrame,
} from './mjpeg-hub';

const debugMjpeg = getDebug('playground:mjpeg', { console: true });

const NEGATIVE_CACHE_MS = 10_000;
const NATIVE_PROBE_INTERVAL_MS = 3000;
const INTERFACE_MJPEG_INITIAL_FRAME_TIMEOUT_MS = 1500;
const INTERFACE_MJPEG_IDLE_STOP_MS = 2000;

const DEFAULT_FPS = 10;
const MAX_FPS = 30;
const MAX_ERROR_BACKOFF_MS = 3000;
const ERROR_LOG_THRESHOLD = 3;

type ActiveInterface = PageAgent['interface'];

function toMjpegFrameDataUrl(data: string, contentType?: string) {
  if (data.startsWith('data:')) {
    return data;
  }
  return `data:${contentType || 'image/jpeg'};base64,${data}`;
}

function getNativeStream(
  nativeUrl: string,
  onResponse: (response: http.IncomingMessage) => void,
): http.ClientRequest {
  const url = new URL(nativeUrl);
  if (url.protocol === 'http:') return http.get(url, onResponse);
  if (url.protocol === 'https:') return https.get(url, onResponse);
  throw new Error('Unsupported native MJPEG URL protocol');
}

/**
 * Inputs the handler reads on every request, late-bound through callbacks
 * so a single handler instance can survive across device reconnects without
 * the server having to swap it.
 */
export interface MjpegStreamSource {
  /** Native MJPEG URL of the current device, or undefined if it has none. */
  getNativeUrl(): string | undefined;
  /** Active interface, used for in-process MJPEG producers such as CDP screencast. */
  getActiveInterface(): ActiveInterface | null;
  /** Polling fallback. Throws if no agent is connected. */
  takeScreenshot(): Promise<string>;
  /** Returns true when polling fallback can capture screenshots. */
  canTakeScreenshot(): boolean;
  /** Returns false while the agent is being recreated. */
  isAgentReady(): boolean;
  /** Optional recovery hook for page-session loss during preview streaming. */
  recoverFromPreviewError?(
    error: unknown,
    reason: string,
  ): Promise<ActiveInterface | null>;
}

/**
 * Owns all of the MJPEG streaming logic that used to live inline on
 * `PlaygroundServer`:
 *   - Tries the device's native MJPEG URL (e.g. WDA's `iproxy 9100`).
 *   - Caches a negative probe for {@link NEGATIVE_CACHE_MS} so a transient
 *     unavailable WDA does not lock us into polling forever.
 *   - Falls back to polling `screenshotBase64()` and emitting multipart frames.
 *   - While polling, periodically re-probes the native URL and tears down
 *     the polling socket the moment native comes back, so the client
 *     `<img>` reconnects onto the native stream.
 *
 * State lives on the handler instance, so callers can `reset()` on device
 * reconnect to drop the cached probe result.
 */
export class MjpegStreamHandler {
  private nativeAvailable: boolean | null = null;
  private nativeFailedAt: number | null = null;
  private lastPollingFrame?: string;
  private readonly pollingResponses = new Set<Response>();
  private readonly interfaceMjpegHub: InterfaceMjpegHub =
    createInterfaceMjpegHub({
      initialFrameTimeoutMs: INTERFACE_MJPEG_INITIAL_FRAME_TIMEOUT_MS,
      idleStopMs: INTERFACE_MJPEG_IDLE_STOP_MS,
      debug: debugMjpeg,
    });

  constructor(private readonly source: MjpegStreamSource) {}

  /** Drop the cached probe result — call this when the agent reconnects. */
  reset(): void {
    this.nativeAvailable = null;
    this.nativeFailedAt = null;
    this.lastPollingFrame = undefined;
    this.interfaceMjpegHub.stopProducer();
  }

  shutdown(): void {
    this.interfaceMjpegHub.shutdown();
    for (const response of this.pollingResponses) response.destroy();
  }

  getLastFrameBase64(): string | undefined {
    const interfaceFrame = this.interfaceMjpegHub.getLastFrame();
    if (interfaceFrame) {
      return toMjpegFrameDataUrl(
        interfaceFrame.data,
        interfaceFrame.contentType,
      );
    }
    return this.lastPollingFrame
      ? toMjpegFrameDataUrl(this.lastPollingFrame)
      : undefined;
  }

  async serve(req: Request, res: Response): Promise<void> {
    const nativeUrl = this.source.getNativeUrl();
    const recentlyFailed =
      this.nativeAvailable === false &&
      this.nativeFailedAt !== null &&
      Date.now() - this.nativeFailedAt < NEGATIVE_CACHE_MS;

    if (nativeUrl && !recentlyFailed) {
      const proxied = await this.probeAndProxyNative(nativeUrl, req, res);
      if (proxied) return;
    }

    const activeInterface = this.source.getActiveInterface();
    if (activeInterface) {
      const interfaceStreamStarted = await this.interfaceMjpegHub.streamRequest(
        req,
        res,
        activeInterface,
        async (startupError) =>
          (await this.source.recoverFromPreviewError?.(
            startupError,
            'interface MJPEG startup',
          )) ?? null,
      );
      if (interfaceStreamStarted) return;
    }

    if (!this.source.canTakeScreenshot()) {
      res.status(500).json({
        error: 'Screenshot method not available on current interface',
      });
      return;
    }

    if (res.destroyed) return;
    this.pollingResponses.add(res);
    try {
      await this.streamPolling(req, res);
    } finally {
      this.pollingResponses.delete(res);
    }
  }

  private probeAndProxyNative(
    nativeUrl: string,
    req: Request,
    res: Response,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      debugMjpeg('trying native MJPEG stream');
      let proxyReq: http.ClientRequest;
      try {
        proxyReq = getNativeStream(nativeUrl, (proxyRes) => {
          const statusCode = proxyRes.statusCode ?? 0;
          if (statusCode >= 400) {
            this.nativeAvailable = false;
            this.nativeFailedAt = Date.now();
            proxyRes.resume();
            debugMjpeg(
              `native stream returned HTTP ${statusCode}, using polling mode`,
            );
            resolve(false);
            return;
          }
          this.nativeAvailable = true;
          this.nativeFailedAt = null;
          debugMjpeg('streaming via native WDA MJPEG server');
          const contentType = proxyRes.headers['content-type'];
          if (contentType) res.setHeader('Content-Type', contentType);
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Connection', 'keep-alive');
          proxyRes.pipe(res);
          req.on('close', () => proxyReq.destroy());
          resolve(true);
        });
      } catch {
        this.nativeAvailable = false;
        this.nativeFailedAt = Date.now();
        debugMjpeg('native stream URL is invalid, using polling mode');
        resolve(false);
        return;
      }
      proxyReq.on('error', (err) => {
        this.nativeAvailable = false;
        this.nativeFailedAt = Date.now();
        debugMjpeg(
          `native stream unavailable (${(err as NodeJS.ErrnoException).code ?? err.name}), using polling mode`,
        );
        resolve(false);
      });
    });
  }

  private probeNativeLiveness(nativeUrl: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let probe: http.ClientRequest;
      try {
        probe = getNativeStream(nativeUrl, (probeRes) => {
          const statusCode = probeRes.statusCode ?? 0;
          const reachable = statusCode >= 200 && statusCode < 400;
          probeRes.destroy();
          resolve(reachable);
        });
      } catch {
        resolve(false);
        return;
      }
      probe.setTimeout(1000, () => {
        probe.destroy();
        resolve(false);
      });
      probe.on('error', () => resolve(false));
    });
  }

  private async streamPolling(req: Request, res: Response): Promise<void> {
    const parsedFps = Number(req.query.fps);
    const fps = Math.min(
      Math.max(Number.isNaN(parsedFps) ? DEFAULT_FPS : parsedFps, 1),
      MAX_FPS,
    );
    const interval = Math.round(1000 / fps);
    const boundary = 'mjpeg-boundary';
    debugMjpeg(`streaming via polling mode (${fps}fps)`);

    res.setHeader(
      'Content-Type',
      `multipart/x-mixed-replace; boundary=${boundary}`,
    );
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Connection', 'keep-alive');

    let stopped = false;
    let consecutiveErrors = 0;

    // While in polling mode, periodically re-probe the native URL. As soon
    // as it becomes reachable, destroy this socket so the client's <img>
    // fires onError and reconnects onto the native stream. (res.end() leaves
    // the multipart frame visually frozen in some browsers.)
    const nativeUrl = this.source.getNativeUrl();
    let probeTimer: ReturnType<typeof setInterval> | undefined;
    let resume: (() => void) | undefined;
    const stop = () => {
      stopped = true;
      if (probeTimer) clearInterval(probeTimer);
      resume?.();
    };
    req.on('close', stop);
    if (nativeUrl) {
      probeTimer = setInterval(async () => {
        if (stopped) return;
        const reachable = await this.probeNativeLiveness(nativeUrl);
        if (reachable && !stopped) {
          debugMjpeg(
            'native stream came online, ending polling so client reconnects',
          );
          this.nativeAvailable = true;
          this.nativeFailedAt = null;
          stop();
          try {
            res.destroy();
          } catch {
            /* socket already closed */
          }
        }
      }, NATIVE_PROBE_INTERVAL_MS);
    }

    while (!stopped && !res.destroyed) {
      if (!this.source.isAgentReady()) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }

      const frameStart = Date.now();
      try {
        const base64 = await this.source.takeScreenshot();
        if (stopped || res.destroyed) break;
        consecutiveErrors = 0;
        this.lastPollingFrame = base64;

        const writable = writeMjpegFrame(res, boundary, {
          data: base64,
          contentType: 'image/jpeg',
        });
        // A paused client may never drain. Let either disconnect or native
        // recovery interrupt the wait without starting another capture.
        if (!writable && !stopped && !res.destroyed) {
          await new Promise<void>((resolve) => {
            const onDrain = () => {
              res.off('drain', onDrain);
              res.off('close', stop);
              resume = undefined;
              resolve();
            };
            resume = onDrain;
            res.once('drain', onDrain);
            res.once('close', stop);
          });
        }
        if (stopped || res.destroyed) break;
      } catch (err) {
        if (stopped) break;
        const recoveredInterface = await this.source.recoverFromPreviewError?.(
          err,
          'polling MJPEG frame capture',
        );
        if (recoveredInterface) {
          consecutiveErrors = 0;
          continue;
        }
        consecutiveErrors++;
        if (consecutiveErrors <= ERROR_LOG_THRESHOLD) {
          console.error('MJPEG frame error:', err);
        } else if (consecutiveErrors === ERROR_LOG_THRESHOLD + 1) {
          console.error(
            'MJPEG: suppressing further errors, retrying silently...',
          );
        }
        const backoff = Math.min(
          1000 * consecutiveErrors,
          MAX_ERROR_BACKOFF_MS,
        );
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }

      const elapsed = Date.now() - frameStart;
      const remaining = interval - elapsed;
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    }
    if (probeTimer) clearInterval(probeTimer);
  }
}
