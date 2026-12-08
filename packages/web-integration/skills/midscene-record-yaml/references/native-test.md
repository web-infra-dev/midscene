# Native Midscene Test project

Use this as a minimal shape, adapting URL, readiness and reset to the actual evidence.
Install `@midscene/test`, `@midscene/web`, and Playwright in the consuming project.
Install its browser with `pnpm exec playwright install chromium`.
Configure the regular model through environment variables (base URL, API key,
model name and family). Keep credentials outside tracked files.

## Keep source evidence and generated tests separate

Use the configured artifact root (`MIDSCENE_RUN_DIR`, default `midscene_run/`):

```text
midscene_run/
  recordings/<capture>/           # Read-only source evidence
  replays/<workflow>/             # Generated project, outside recordings/
    case.yaml
    midscene.config.ts
    runs/run-1/
      report/
      test-results/
      log/
```

A consuming project's test directory is also suitable for the generated project.
Record the original evidence path and relevant frame IDs alongside the business
outline. Inspect the initial state and key transitions before assuming empty
lists or defining exact totals: pre-existing cart items, for example, must be
accounted for in the reset and expected result.

## midscene.config.ts

```ts
import { defineFileSetup, defineTestProject } from '@midscene/test/config';
import { createMidsceneNodes } from '@midscene/test/midscene';
import { PlaywrightAgent } from '@midscene/web/playwright/agent';
import { chromium } from 'playwright';

type Context = { agent: PlaywrightAgent };
const fileSetup = defineFileSetup<Context, undefined>({
  name: 'web',
  async setup({ onTeardown }) {
    const browser = await chromium.launch();
    onTeardown(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('https://todomvc.com/examples/react/dist/');
    await page.locator('.new-todo').waitFor({ state: 'visible' });
    const agent = new PlaywrightAgent(page, { generateReport: false });
    onTeardown(() => agent.destroy());
    return { agent };
  },
});

export default defineTestProject({
  projects: [{
    name: 'recorded-web',
    fileSetup,
    files: { include: ['case.yaml'] },
    retry: 0,
  }],
  nodes: createMidsceneNodes<Context>({
    agentClass: PlaywrightAgent,
    getAgent: ({ context }) => context.agent,
  }),
  test: { maxConcurrentFiles: 1, testTimeout: 180_000 },
});
```

A fresh context resets this TodoMVC example's local storage. It does not reset
server-side data on other sites. With several cases in one file, use a standard
`beforeEach` reset instead of assuming `fileSetup` runs before each case.

## case.yaml

```yaml
cases:
  - name: Add and complete a todo
    steps:
      - aiAct:
          prompt: Add a todo named "Review recording" by typing in the new todo field and pressing Enter.
      - aiAssert:
          prompt: The list contains exactly one todo, named "Review recording", and it is not completed.
      - aiAct:
          prompt: Mark the todo named "Review recording" as completed.
      - aiAssert:
          prompt: The only todo is "Review recording"; its checkbox is checked, its text is struck through, and the footer shows 0 items left.
```

This is an illustrative workflow, not evidence that a user's recording contains
these steps. Author the actual case from the stated business outline and
screenshots, writing case names and prompts in the user's conversation language
by default while keeping exact on-page UI text and entered values verbatim.

## Inspect and run

From the directory containing the generated config:

```sh
pnpm exec midscene-test nodes --config midscene.config.ts
MIDSCENE_RUN_DIR="$PWD/runs/run-1" pnpm exec midscene-test case.yaml --config midscene.config.ts --result-dir ./runs/run-1/test-results
# Repeat sequentially with run-2 and run-3 only after each preceding run passes.
```

Read the CLI's actual result and report paths. `--result-dir` selects result
storage, not the native HTML report root. Use `MIDSCENE_RUN_DIR` for the artifact
root; config discovery is based on cwd, so use an explicit `--config` when needed.
Check the installed CLI's `--help` if options differ. Keep the final configuration
and model settings identical across all three validation runs.


## Optional XPath acceleration

Pure AI is the default unless acceleration is requested. Discuss the additional
validation cost when speed or repeated execution matters. An explicit request
for XPath acceleration must not be silently downgraded to pure AI; if validation
cannot finish, identify the unvalidated mode and remaining runs.

For a fixed control, a native step can use an independently meaningful visual
prompt plus a public DOM hint:

```yaml
- aiTap:
    prompt: Click the green Submit new issue button below the comment editor.
    options:
      xpath: "//button[normalize-space(.)='Submit new issue']"
```

If delivering hints, freeze two variants of the same business test: pure AI
(remove all XPath hints, disable locate cache) and XPath-enabled. Run each three
times with `retry: 0` and the same reset. Report both sets separately; XPath
success alone says nothing about the visual prompt. Do not reuse a previous
run's locate cache for pure AI. Do not use target source, hidden application
state or private JS hooks for readiness; use `aiWaitFor` or publicly visible
DOM conditions, including a positive destination condition.
