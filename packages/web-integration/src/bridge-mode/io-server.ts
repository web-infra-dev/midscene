import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from 'node:http';
import { sleep } from '@midscene/core/utils';
import { getDebug } from '@midscene/shared/logger';
import { logMsg } from '@midscene/shared/utils';
import { Server, type Socket as ServerSocket } from 'socket.io';
import { io as ClientIO } from 'socket.io-client';

import {
  type BridgeCall,
  type BridgeCallResponse,
  BridgeCallTimeout,
  type BridgeConnectedEventPayload,
  BridgeErrorCodeNoClientConnected,
  BridgeEvent,
  BridgeSignalKill,
  DefaultBridgeServerHost,
  DefaultBridgeServerPort,
} from './common';

const debug = getDebug('web:bridge:io-server');

declare const __VERSION__: string;

/**
 * Returns true if the given Origin header value is allowed to connect
 * to the bridge server. Trusted origins are:
 * - No Origin header (local Node.js processes like killRunningServer)
 * - chrome-extension:// origins (the Midscene Chrome extension)
 *
 * Browser pages (https://evil.com, etc.) are rejected to prevent
 * Cross-Site WebSocket Hijacking (CSWSH) attacks.
 */
function isTrustedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  return false;
}

export const killRunningServer = async (
  port?: number,
  host = DefaultBridgeServerHost,
) => {
  try {
    const client = ClientIO(`ws://${host}:${port || DefaultBridgeServerPort}`, {
      query: {
        [BridgeSignalKill]: 1,
      },
    });
    await sleep(300);
    await client.close();
  } catch (e) {
    debug('failed to kill port: %O', e);
  }
};

// ws server, this is where the request is sent
export class BridgeServer {
  private callId = 0;
  private io: Server | null = null;
  private socket: ServerSocket | null = null;
  private listeningTimeoutId: NodeJS.Timeout | null = null;
  private listeningTimerFlag = false;
  private connectionTipTimer: NodeJS.Timeout | null = null;
  public calls: Record<string, BridgeCall> = {};

  private connectionLost = false;
  private connectionLostReason = '';

  constructor(
    public host: string,
    public port: number,
    public onConnect?: () => void,
    public onDisconnect?: (reason: string) => void,
    public closeConflictServer?: boolean,
  ) {}

  async listen(
    opts: {
      timeout?: number | false;
    } = {},
  ): Promise<void> {
    const { timeout = 30000 } = opts;

    return new Promise((resolve, reject) => {
      if (this.listeningTimerFlag) {
        return reject(new Error('already listening'));
      }
      this.listeningTimerFlag = true;

      // Create HTTP server — no /bridge-auth endpoint needed since we use
      // pure Origin checking in the Socket.IO middleware below.
      const httpServer = createServer(
        (_req: IncomingMessage, res: ServerResponse) => {
          res.writeHead(404);
          res.end();
        },
      );

      const listen = (replaceConflict: boolean) => {
        this.listeningTimeoutId = timeout
          ? setTimeout(() => {
              reject(
                new Error(
                  `no extension connected after ${timeout}ms (${BridgeErrorCodeNoClientConnected})`,
                ),
              );
            }, timeout)
          : null;

        this.connectionTipTimer =
          !timeout || timeout > 3000
            ? setTimeout(() => {
                logMsg('waiting for bridge to connect...');
              }, 2000)
            : null;

        const onListening = () => {
          httpServer.off('error', onError);
          resolve();
        };
        const onError = async (err: NodeJS.ErrnoException) => {
          httpServer.off('listening', onListening);
          this.clearListeningTimers();
          if (replaceConflict && err.code === 'EADDRINUSE' && this.io) {
            await killRunningServer(this.port, this.host);
            if (!this.io) {
              reject(new Error('Bridge closed during conflict resolution'));
              return;
            }
            listen(false);
            return;
          }
          reject(new Error(`Bridge Listening Error: ${err.message}`));
        };
        httpServer.once('listening', onListening);
        httpServer.once('error', onError);
        httpServer.listen(this.port, this.host);
      };

      // Bind first. Only contact another bridge if this address is in use.
      listen(Boolean(this.closeConflictServer));

      // Now create Socket.IO Server attached to the already-listening HTTP server
      this.io = new Server(httpServer, {
        maxHttpBufferSize: 100 * 1024 * 1024, // 100MB
        // Increase pingTimeout to tolerate Chrome MV3 Service Worker suspension.
        // The SW keepalive alarm fires every ~24s; default pingTimeout (20s) may
        // be too short if the SW is suspended between alarm pings.
        pingTimeout: 60000,
      });

      this.io.use((socket, next) => {
        // Reject connections from untrusted browser origins to prevent
        // Cross-Site WebSocket Hijacking (CSWSH) and unauthorized kill signals.
        // The browser automatically sets the Origin header on WebSocket
        // handshakes, and JavaScript cannot override it.
        const origin = socket.handshake.headers.origin;
        if (!isTrustedOrigin(origin)) {
          debug('connection rejected: untrusted origin=%s', origin);
          return next(new Error('origin not allowed'));
        }

        // Allow new connections to replace old ones (reconnection after
        // extension Stop→Start). If the old socket is already disconnected
        // or unresponsive, accept the new connection immediately.
        if (
          socket.handshake.url.includes(BridgeSignalKill) === false &&
          this.socket?.connected
        ) {
          return next(new Error('server already connected by another client'));
        }
        next();
      });

      this.io.on('connection', (socket) => {
        // check the connection url
        const url = socket.handshake.url;
        if (url.includes(BridgeSignalKill)) {
          console.warn('kill signal received, closing bridge server');
          return this.close();
        }

        this.connectionLost = false;
        this.connectionLostReason = '';
        this.listeningTimeoutId && clearTimeout(this.listeningTimeoutId);
        this.listeningTimeoutId = null;
        this.connectionTipTimer && clearTimeout(this.connectionTipTimer);
        this.connectionTipTimer = null;
        if (this.socket?.connected) {
          socket.emit(BridgeEvent.Refused);
          socket.disconnect();
          logMsg(
            'refused new connection: server already connected by another client',
          );
          return;
        }

        // Clean up stale old socket if it exists but is no longer connected
        if (this.socket) {
          try {
            this.socket.disconnect();
          } catch (e) {
            logMsg(`failed to disconnect stale socket: ${e}`);
          }
          this.socket = null;
        }

        try {
          logMsg('one client connected');
          this.socket = socket;

          const clientVersion = socket.handshake.query.version;
          logMsg(
            `Bridge connected, cli-side version v${__VERSION__}, browser-side version v${clientVersion}`,
          );

          socket.on(BridgeEvent.CallResponse, (params: BridgeCallResponse) => {
            const id = params.id;
            const response = params.response;
            const error = params.error;

            this.triggerCallResponseCallback(id, error, response);
          });

          socket.on('disconnect', (reason: string) => {
            this.connectionLost = true;
            this.connectionLostReason = reason;
            this.socket = null;

            // flush all pending calls as error and clean up completed calls
            for (const id in this.calls) {
              const call = this.calls[id];

              if (!call.responseTime) {
                const errorMessage = this.connectionLostErrorMsg();
                this.triggerCallResponseCallback(
                  id,
                  new Error(errorMessage),
                  null,
                );
              }
            }

            // Clean up completed calls to prevent memory leaks in long-running sessions
            for (const id in this.calls) {
              if (this.calls[id].responseTime) {
                delete this.calls[id];
              }
            }

            this.onDisconnect?.(reason);
          });

          setTimeout(() => {
            this.onConnect?.();

            const payload = {
              version: __VERSION__,
            } as BridgeConnectedEventPayload;
            socket.emit(BridgeEvent.Connected, payload);
            Promise.resolve().then(() => {
              for (const id in this.calls) {
                if (this.calls[id].callTime === 0) {
                  this.emitCall(id);
                }
              }
            });
          }, 0);
        } catch (e) {
          logMsg(`failed to handle connection event: ${e}`);
        }
      });

      this.io.on('close', () => {
        this.close();
      });
    });
  }

  private connectionLostErrorMsg = () => {
    return `Connection lost, reason: ${this.connectionLostReason}`;
  };

  private async triggerCallResponseCallback(
    id: string | number,
    error: Error | string | null,
    response: any,
  ) {
    const call = this.calls[id];
    if (!call) {
      throw new Error(`call ${id} not found`);
    }
    // Ensure error is always an Error object (bridge client may send strings)
    if (error) {
      call.error =
        error instanceof Error
          ? error
          : new Error(typeof error === 'string' ? error : String(error));
    } else {
      call.error = undefined;
    }
    call.response = response;
    call.responseTime = Date.now();

    call.callback(call.error, response);
  }

  private async emitCall(id: string) {
    const call = this.calls[id];
    if (!call) {
      throw new Error(`call ${id} not found`);
    }

    if (this.connectionLost) {
      const message = `Connection lost, reason: ${this.connectionLostReason}`;
      call.callback(new Error(message), null);
      return;
    }

    if (this.socket) {
      this.socket.emit(BridgeEvent.Call, {
        id,
        method: call.method,
        args: call.args,
      });
      call.callTime = Date.now();
    }
  }

  async call<T = any>(
    method: string,
    args: any[],
    timeout = BridgeCallTimeout,
  ): Promise<T> {
    const id = `${this.callId++}`;

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        logMsg(`bridge call timeout, id=${id}, method=${method}, args=`, args);
        this.calls[id].error = new Error(
          `Bridge call timeout after ${timeout}ms: ${method}`,
        );
        reject(this.calls[id].error);
      }, timeout);

      this.calls[id] = {
        method,
        args,
        response: null,
        callTime: 0,
        responseTime: 0,
        callback: (error: Error | undefined, response: any) => {
          clearTimeout(timeoutId);
          if (error) {
            reject(error);
          } else {
            resolve(response);
          }
        },
      };

      this.emitCall(id);
    });
  }

  private clearListeningTimers() {
    this.listeningTimeoutId && clearTimeout(this.listeningTimeoutId);
    this.connectionTipTimer && clearTimeout(this.connectionTipTimer);
  }

  // do NOT restart after close
  async close() {
    this.clearListeningTimers();
    const closeProcess = this.io?.close();
    this.io = null;

    return closeProcess;
  }
}
