import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, rs } from '@rstest/core';
import { type Dialog, chromium } from 'playwright';
import { WebRecorder } from '../../../src/recorder/recorder';
import { readTrace } from '../../../src/recorder/trace-io';

it.each(['alert', 'confirm', 'prompt'] as const)(
  'explains a pending %s on stop without answering it for the user',
  async (type) => {
    const browser = await chromium.launch();
    const root = mkdtempSync(join(tmpdir(), 'recorder-dialog-stop-'));
    const warning = rs.spyOn(console, 'warn').mockImplementation(() => {});
    let dialog: Dialog | undefined;
    try {
      const page = await browser.newPage();
      const recorder = new WebRecorder(page);
      await recorder.start(join(root, 'capture'));
      const opened = page.waitForEvent('dialog');
      let answered = false;
      const answer = page
        .evaluate((type) => {
          if (type === 'alert') return alert('Private dialog message');
          if (type === 'confirm') return confirm('Private dialog message');
          return prompt('Private dialog message');
        }, type)
        .then(() => {
          answered = true;
        });
      dialog = await opened;
      let finished = false;
      const stopped = recorder.stop().then((dir) => {
        finished = true;
        return dir;
      });
      void stopped.catch(() => undefined);
      await expect
        .poll(() => warning.mock.calls.flat().join(' '))
        .toContain('Answer it in the browser');
      expect(warning.mock.calls.flat().join(' ')).not.toContain(
        'Private dialog message',
      );
      expect(answered).toBe(false);
      expect(finished).toBe(false);
      await dialog.dismiss();
      dialog = undefined;
      await answer;
      const trace = readTrace(await stopped);
      expect(trace.meta.status).toBe('complete');
      expect(trace.events).toContainEqual(
        expect.objectContaining({
          type: 'dialog',
          dialog: type,
          handling: 'browser',
        }),
      );
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      await dialog?.dismiss().catch(() => undefined);
      await browser.close();
      warning.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
