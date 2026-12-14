import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, rs } from '@rstest/core';
import { AndroidDevice } from '../../src';

// Opt in with MIDSCENE_ANDROID_IME_TEST_DEVICE=<serial> on an unlocked
// portrait device with Chrome set up and a composing keyboard selected.
// This opens a local page and overwrites the device clipboard.
const deviceId = process.env.MIDSCENE_ANDROID_IME_TEST_DEVICE;

it.skipIf(!deviceId)(
  'commits ASCII while keeping the Android keyboard open',
  async () => {
    if (!deviceId) throw new Error('Missing Android test device');
    const device = new AndroidDevice(deviceId, {
      imeStrategy: 'always-yadb',
      autoDismissKeyboard: false,
    });
    const events = new Set<string>();
    const server = createServer((req, res) => {
      if (req.url !== '/') {
        events.add(req.url ?? '');
        res.writeHead(204).end();
        return;
      }
      res.setHeader('Content-Type', 'text/html');
      res.end(`<textarea style="position:fixed;inset:0;width:100%;height:100%"></textarea>
      <script>
        const field = document.querySelector('textarea');
        field.onfocus = () => fetch('/focused');
        field.oninput = event => {
          if (!event.isComposing && field.value === 'python') fetch('/committed');
        };
        fetch('/ready');
      </script>`);
    });

    try {
      const adb = await device.connect();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing TCP address');
      const port = (
        await adb.adbExec(['reverse', 'tcp:0', `tcp:${address.port}`])
      ).trim();
      try {
        await adb.shell(
          `am start -a android.intent.action.VIEW -d http://127.0.0.1:${port}/ com.android.chrome`,
        );
        await rs.waitFor(() => expect(events).toContain('/ready'), {
          timeout: 10000,
        });
        const { width, height } = await device.size();
        await device.inputPrimitives.pointer.tap({
          x: width / 2,
          y: height / 3,
        });
        await rs.waitFor(() => expect(events).toContain('/focused'), {
          timeout: 3000,
        });
        await rs.waitFor(
          async () =>
            expect((await adb.isSoftKeyboardPresent()).isKeyboardShown).toBe(
              true,
            ),
          { timeout: 5000 },
        );
        await device.inputPrimitives.keyboard.typeText('python');
        await rs.waitFor(() => expect(events).toContain('/committed'), {
          timeout: 3000,
        });
        expect((await adb.isSoftKeyboardPresent()).isKeyboardShown).toBe(true);
      } finally {
        await adb.removePortReverse(port);
      }
    } finally {
      server.close();
      await device.destroy();
    }
  },
);
