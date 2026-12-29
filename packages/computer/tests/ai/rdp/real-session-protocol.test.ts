import { describe, expect, it } from '@rstest/core';
import { ComputerAgent, RDPDevice } from '../../../src';

import { realRdpEnv } from './real-rdp-env';
const TRANSIENT_REAL_RDP_FAILURE_PATTERN =
  /ERRCONNECT_CONNECT_FAILED|ERRINFO_RPC_INITIATED_DISCONNECT|administrative tool on the server in another session/u;
const MAX_REAL_RDP_ATTEMPTS = 3;

function makeRealReportFileName(attempt: number) {
  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '-')
    .replace('Z', '');

  return `rdp-real-settings-ai-report-${timestamp}-attempt-${attempt}`;
}

function createRealRdpDevice() {
  return new RDPDevice({
    host: realRdpEnv.host,
    port: realRdpEnv.port,
    username: realRdpEnv.username,
    password: realRdpEnv.password,
    adminSession: false,
    ignoreCertificate: realRdpEnv.ignoreCertificate,
  });
}

function isTransientRealRdpFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSIENT_REAL_RDP_FAILURE_PATTERN.test(message);
}

async function delay(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe(
  '@midscene/computer real RDP protocol session',
  {
    timeout: 8 * 60 * 1000,
  },
  () => {
    it('opens the Windows Start menu and enters Settings through the protocol backend', async () => {
      let lastError: unknown;

      for (let attempt = 1; attempt <= MAX_REAL_RDP_ATTEMPTS; attempt++) {
        let device: RDPDevice | undefined;
        try {
          device = createRealRdpDevice();
          await device.connect();

          const agent = new ComputerAgent(device, {
            aiActionContext:
              'You are controlling a remote Windows desktop directly through the RDP protocol. Every screenshot and action comes from the remote machine itself, not from the local macOS desktop.',
            generateReport: true,
            autoPrintReportMsg: false,
            reportFileName: makeRealReportFileName(attempt),
          });

          const result = await agent.aiAct(
            'Click the Windows Start button on the remote desktop, open the Settings app, and stop only after the Windows Settings page is clearly visible in the remote screenshot.',
          );

          expect(result).toBeTruthy();
          return;
        } catch (error) {
          lastError = error;

          if (
            !isTransientRealRdpFailure(error) ||
            attempt === MAX_REAL_RDP_ATTEMPTS
          ) {
            throw error;
          }

          await delay(attempt * 2_000);
        } finally {
          await device?.destroy().catch(() => {});
        }
      }

      throw lastError;
    });
  },
);
