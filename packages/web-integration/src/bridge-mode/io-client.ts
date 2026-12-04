import { assert } from '@midscene/shared/utils';
import { io as ClientIO, type Socket as ClientSocket } from 'socket.io-client';
import {
  type BridgeCallRequest,
  type BridgeCallResponse,
  type BridgeConnectedEventPayload,
  BridgeEvent,
} from './common';

declare const __VERSION__: string;

// ws client, this is where the request is processed
export class BridgeClient {
  private closeConnection?: (error: Error) => void;
  public serverVersion: string | null = null;
  constructor(
    public endpoint: string,
    public onBridgeCall: (method: string, args: any[]) => Promise<any>,
    public onDisconnect?: () => void,
  ) {}

  async connect(): Promise<unknown> {
    if (this.closeConnection)
      throw new Error('Bridge client is already connecting or connected');
    return new Promise<ClientSocket>((resolve, reject) => {
      // Force WebSocket if XMLHttpRequest is not available (e.g., Service Worker)
      const forceWebSocket = typeof XMLHttpRequest === 'undefined';

      const socket = ClientIO(this.endpoint, {
        reconnection: false,
        // Force WebSocket in environments without XHR (Service Worker)
        ...(forceWebSocket ? { transports: ['websocket'] } : {}),
        query: {
          version: __VERSION__,
        },
      });

      let connected = false;
      const close = (error: Error) => {
        if (this.closeConnection !== close) return;
        clearTimeout(timeout);
        this.closeConnection = undefined;
        this.serverVersion = null;
        socket.disconnect();
        if (connected) this.onDisconnect?.();
        else reject(error);
      };
      const timeout = setTimeout(() => {
        close(new Error('failed to connect to bridge server after timeout'));
      }, 5 * 1000);
      this.closeConnection = close;
      socket.on('disconnect', (reason) => close(new Error(reason)));
      socket.on('connect_error', close);
      socket.on(BridgeEvent.Refused, (reason) =>
        close(new Error(reason || 'bridge refused')),
      );
      socket.on(
        BridgeEvent.Connected,
        (payload: BridgeConnectedEventPayload) => {
          if (this.closeConnection !== close) return;
          clearTimeout(timeout);
          connected = true;
          this.serverVersion = payload?.version || 'unknown';
          resolve(socket);
        },
      );
      socket.on(BridgeEvent.Call, (call: BridgeCallRequest) => {
        if (this.closeConnection !== close) return;
        const id = call.id;
        assert(typeof id !== 'undefined', 'call id is required');
        (async () => {
          let response: any;
          try {
            response = await this.onBridgeCall(call.method, call.args);
          } catch (e: any) {
            const errorContent = `Error from bridge client when calling, method: ${call.method}, args: ${call.args}, error: ${e?.message || e}\n${e?.stack || ''}`;
            console.error(errorContent);
            if (this.closeConnection !== close) return;
            return socket.emit(BridgeEvent.CallResponse, {
              id,
              error: errorContent,
            } as BridgeCallResponse);
          }
          if (this.closeConnection !== close) return;
          socket.emit(BridgeEvent.CallResponse, {
            id,
            response,
          } as BridgeCallResponse);
        })();
      });
    });
  }

  disconnect() {
    this.closeConnection?.(new Error('Bridge client disconnected'));
  }
}
