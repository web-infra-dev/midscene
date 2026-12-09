# @midscene/web

Automate UI actions, extract data, and perform assertions using AI for web browsers.

- **Playwright integration**: <https://www.midscenejs.com/integrate-with-playwright.html>
- **Puppeteer integration**: <https://www.midscenejs.com/integrate-with-puppeteer.html>
- **Bridge mode**: <https://www.midscenejs.com/bridge-mode.html>

## Web recording (experimental)

Capture browser evidence for later YAML or roadbook authoring. This tool does not
replay actions or call a model. Install Playwright 1.65 or newer (the recorder uses
removable page instrumentation) and its bundled Chromium:

```sh
pnpm add @midscene/web playwright@^1.65.0
pnpm exec playwright install chromium
pnpm exec midscene-record web --url https://todomvc.com/examples/react/dist/ --out ./midscene_run/recordings/todo
```

Interact with the browser, then press Enter / Ctrl+C or close the recorded windows. Non-interactive callers
can keep stdin open and send a newline, or send SIGINT. The selected output directory must not exist; its parent is created if needed.

To retain a dedicated login profile on macOS:

```sh
pnpm exec midscene-record browser chrome --port 9222 --url https://example.com
# Sign in manually, then record the matching tab:
pnpm exec midscene-record web --url https://example.com/ --out ./midscene_run/recordings/example --cdp http://127.0.0.1:9222
```

CDP connections require an exact URL match. If multiple tabs match, the error
lists target IDs; pass `--tab <target-id>`. Disconnecting the recorder does not
close the existing browser. The dedicated launcher also accepts `msedge`; it is
macOS-only. Other systems can attach to a manually launched Chromium CDP endpoint.

SDK usage with an existing Playwright Chromium page:

```ts
import { WebRecorder, readTrace } from '@midscene/web/recorder';

const recorder = new WebRecorder(page);
try {
  await recorder.start('./midscene_run/recordings/demo');
  // Let the user interact with the page.
  await waitForUserToFinish();
  const directory = await recorder.stop();
  const trace = readTrace(directory);
} finally {
  await recorder.dispose(); // Removes instrumentation, never closes the browser.
}
```

Outputs: `trace.json` (status and frame metadata), `events.jsonl`, `frames/*.jpg`,
and `brief.md` (neutral evidence index). Events and images are written during
capture. Only successful finalization publishes `status: complete`; `readTrace`
rejects incomplete recordings. Keep interrupted outputs for diagnosis. Never
modify the source recording to make a downstream test pass.

**Privacy:** screenshots, entered text (including passwords), file names and URLs
are not masked. Record only data you intend to retain. A downstream visual model
may receive screenshots; recording itself makes no model requests.

Current coverage: top-level clicks, keys, text edits, selection, scrolling,
hover effects, dialog answers, selected file names, navigation and popup pages.
Iframes are not instrumented; file contents are not saved. Dialogs stay under
user control unless an explicit SDK callback is supplied. Images include physical
dimensions and page identity, but CSS-to-image mapping is `unknown`, including
after resize or zoom. Timestamps use Unix epoch milliseconds. Missing before/after
images are left absent, not replaced with unrelated frames. Recordable evidence
does not imply that every operation can be represented in standard YAML.
Scroll events omit `from` when the pre-scroll position was not observed; an
unknown origin must not be interpreted as zero or used to infer direction.

[中文说明](./README.zh.md)

## Turn a recording into YAML

The npm package includes the [midscene-record-yaml Skill](./skills/midscene-record-yaml/SKILL.md).
Ask your coding agent to read
`node_modules/@midscene/web/skills/midscene-record-yaml/SKILL.md` and convert a
completed recording directory into a native Midscene Test case. npm installation
does not automatically register the Skill with your agent; reference that path
explicitly or install the directory using your agent's skill mechanism.

The Skill pauses for user input while recording, then presents the business
outline and proceeds automatically through native YAML generation, config setup,
and three clean live-model runs per mode with state reset and retained reports
(three pure AI runs, plus three XPath runs when delivering acceleration hints),
stopping only for real blockers or user decisions. Generated YAML and summaries
match the user's conversation language by default while preserving exact on-page
labels and inputs.
It also accepts actual browser exploration evidence when no recording exists.
Install `@midscene/test` separately to run generated tests. Recording alone does
not need model credentials; visual validation does.

The CLI defaults to bundled Chromium; use `--browser chrome` or `--browser msedge` for an installed browser. It captures ancestor context by default. Recording checks removable instrumentation support on a temporary blank page before instrumenting your tab. Older Playwright versions remain supported by other integrations. Cancelling before recording starts creates no completed trace; failures after initialization write `failure.json`. Frame metadata preserves raw CDP screencast values, but does not claim a validated CSS-to-image coordinate mapping.


After `Recording started`, operate the browser yourself. Enter, Ctrl+C, or closing
all recorded windows finishes the CLI. After capture starts, connection loss can
also finalize delivered evidence with a limitation; it does not prove intentional
closure or complete business coverage. Startup, page crash, capture and write
failures remain incomplete. `lastObserved` is not a final screenshot.

An open native alert, confirm or prompt can block saving and probe cleanup.
If stopping encounters one, the recorder prints a message: answer it in the
browser to finish saving. It never answers on your behalf unless `onDialog`
is explicitly configured. Stopping does not currently have a bounded timeout
for an unresolved dialog; pressing Ctrl+C again does not bypass it.

For older disconnect recordings, preserve the source and recover delivered
references to a new directory:

```sh
pnpm exec midscene-record recover --source ./interrupted --out ./recovered
```

Recovery never replays actions or infers missing timestamps. Review the original
and recovery limitations before authoring. The Skill requires human-recording
boundaries and black-box evidence; XPath-assisted delivery validates three runs
per mode (pure AI without locate cache, and XPath).
