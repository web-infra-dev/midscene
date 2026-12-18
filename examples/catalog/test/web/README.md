# {{PROJECT_NAME}}

A Midscene Test project for Web, based on the TodoMVC Test Runner example. For direct Playwright integration, see the separate [Playwright example](https://github.com/web-infra-dev/midscene-example/tree/main/playwright-demo).

If you skipped installation during creation, run `{{INSTALL_COMMAND}}`. The `postinstall` script automatically generates `midscene-node-spec.web.md` after each dependency installation. If lifecycle scripts are disabled, run `{{RUN_NODES_COMMAND}}` manually.

Copy `.env.example` to `.env`, then choose and configure a model using the [supported models and setup guide](https://www.midscenejs.com/model-api-setup.html). Do not commit `.env` to your repository; inject the model configuration as environment variables in CI.

After configuring `.env`, run `{{VERIFY_MODEL_COMMAND}}` from the project directory to check model connectivity and Midscene compatibility. This check does not require a browser or device. If it fails, see [Model debugging and observability](https://www.midscenejs.com/model-debugging-observability.html) before running tests.

Install Chromium before the first test: `{{CHROMIUM_INSTALL_COMMAND}}`.

`cases/todo.yaml` visits the public React TodoMVC page. `beforeEach` runs `todo.setup` to open All view, clear page storage, reload, and verify an empty list through the DOM, then creates three Todos through `todo.seed`. The first case checks the seed with `todo.expectState`; the second deletes and completes Todos with AI, then checks the exact remaining state. `afterEach` records the page state through `todo.captureState`. The site must be reachable when tests run.

Run tests with `{{TEST_COMMAND}}`. Read `midscene-node-spec.web.md` for the available Nodes and their inputs.

After changing Node registrations in `midscene.config.ts`, run `{{RUN_NODES_COMMAND}}` to refresh the spec. This loads the configuration without connecting to a device or running tests. Extension factories must only acquire runtime resources inside Node execution.

Tests run serially and stop after the first failed case (`test.bail: 1`). Reports are saved and the browser is closed on failure. Reports are written to `midscene_run/report/`; structured results and diagnostic records are saved in `midscene_run/test-results/<runId>/`. Set `MIDSCENE_RUN_DIR` to change the artifact root.

## How preparation works

| Stage | Frequency | What this example does |
| --- | --- | --- |
| `setup` (project configuration) | Once per project | Starts a shared Browser |
| `fileSetup` (project configuration) | Once per file | Creates a separate BrowserContext and Page; returns the Node `context` |
| `beforeAll` (YAML) | Once before the file's cases | Sets the viewport; the first `getAgent` call creates the Agent for later Nodes to reuse |

`fileSetup` applies to every file; each file declares its own `beforeAll`. The business Node `todo.setup` is unrelated to the `setup` configuration field.

## Usage notes

- YAML controls the viewport size. To customize browser rendering or model image size, set either option in `.env` independently.
  - `MIDSCENE_WEB_DEVICE_SCALE_FACTOR` sets the browser pixel ratio. Enter a positive number such as `1.5` for 150%. Leave it empty to use the display ratio in headed mode (`HEADLESS=false`) or `1` in headless mode.
  - `MIDSCENE_WEB_SCREENSHOT_SHRINK_FACTOR` sets the factor used to shrink images for the model. Use `1` to keep the original screenshot dimensions. Values must be at least `1`. Leave it empty to use the browser pixel ratio, with a minimum of `1`.
- Raise `test.maxConcurrentFiles` to run files concurrently. Cases within a file stay sequential.
- Retries do not repeat these three stages; `beforeEach` resets business state.
- File cleanup destroys the Agent and closes the BrowserContext. The Browser closes after all file cleanup. Isolate backend accounts and data separately.
