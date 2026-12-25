import { getDebug } from '@midscene/shared/logger';
import type { ScrcpyMediaStreamPacket } from '@yume-chan/scrcpy';
import type { Socket } from 'socket.io';

// Bound both large keyframes and long bursts of tiny frames. ACKs cover the
// entire path through the browser's socket handler, not just a local TCP write.
export const SCRCPY_MAX_IN_FLIGHT_BYTES = 8 * 1024 * 1024;
export const SCRCPY_MAX_IN_FLIGHT_PACKETS = 256;
export const SCRCPY_VIDEO_ACK_TIMEOUT_MS = 10_000;
// Start shedding before the transport's hard disconnect limits. A reset
// requests a fresh codec configuration and keyframe once the backlog drains.
const LIVE_PACKET_WINDOW = 12;
const debug = getDebug('android:playground:video', { console: true });

export function buildScrcpyVideoPacket(
  packet: ScrcpyMediaStreamPacket,
  timestamp = Date.now(),
) {
  return {
    data: packet.data,
    type: packet.type,
    timestamp,
    keyFrame: packet.type === 'data' ? packet.keyframe : undefined,
  };
}

// One sender per socket, shared across scrcpy sessions on that connection.
// Never reset credit on a device switch while old packets are still in flight.
export class ScrcpyVideoSender {
  private inFlightBytes = 0;
  private inFlightPackets = 0;
  private failed = false;
  private recovery?: {
    reset: () => Promise<void>;
    timer?: ReturnType<typeof setTimeout>;
  };

  constructor(private readonly socket: Socket) {}

  cancelRecovery() {
    if (this.recovery?.timer) clearTimeout(this.recovery.timer);
    this.recovery = undefined;
  }

  private fail(message: string) {
    if (this.failed) return;
    this.cancelRecovery();
    this.failed = true;
    debug(message);
    // Discard instead of waiting for an overloaded transport to drain. The
    // existing disconnect recovery starts a fresh decoder/configuration/GOP.
    this.socket.conn.close(true);
  }

  send(packet: ScrcpyMediaStreamPacket, reset?: () => Promise<void>) {
    if (this.failed || !this.socket.connected) {
      throw new Error('Cannot send video on a closed scrcpy connection');
    }
    if (this.recovery?.reset !== reset) this.cancelRecovery();
    if (reset && packet.type === 'data') {
      if (this.inFlightPackets >= LIVE_PACKET_WINDOW) {
        this.recovery ??= { reset };
        return;
      }
      if (this.recovery) {
        if (!packet.keyframe) return;
        this.cancelRecovery();
      }
    }
    const bytes = packet.data.byteLength;
    if (
      this.inFlightPackets >= SCRCPY_MAX_IN_FLIGHT_PACKETS ||
      this.inFlightBytes + bytes > SCRCPY_MAX_IN_FLIGHT_BYTES
    ) {
      const message = 'Scrcpy video receiver is too slow; reconnecting preview';
      this.fail(message);
      throw new Error(message);
    }

    this.inFlightBytes += bytes;
    this.inFlightPackets += 1;
    this.socket
      .timeout(SCRCPY_VIDEO_ACK_TIMEOUT_MS)
      .emit(
        'video-data',
        buildScrcpyVideoPacket(packet),
        (error: Error | null) => {
          this.inFlightBytes -= bytes;
          this.inFlightPackets -= 1;
          const recovery = this.recovery;
          if (
            !error &&
            !this.failed &&
            this.socket.connected &&
            recovery &&
            !recovery.timer &&
            this.inFlightPackets <= 2
          ) {
            // resetVideo resolves on writing the control message. Once ACKs
            // drain, nothing else times out if the encoder never sends an IDR.
            recovery.timer = setTimeout(() => {
              if (this.recovery === recovery && this.socket.connected)
                this.fail(
                  'Timed out waiting for a scrcpy keyframe after reset',
                );
            }, SCRCPY_VIDEO_ACK_TIMEOUT_MS);
            void recovery.reset().catch(() => {
              if (this.recovery === recovery)
                this.fail(
                  'Could not resynchronize scrcpy after preview congestion',
                );
            });
          }
          if (error && this.socket.connected) {
            this.fail(
              'Scrcpy video acknowledgement timed out; reconnecting preview',
            );
          }
        },
      );
  }
}
