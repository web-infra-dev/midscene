# {{PROJECT_NAME}}

A Midscene Test project for devices served with `@midscene/connect`.

If you skipped installation during creation, run `{{INSTALL_COMMAND}}`. The `postinstall` script automatically generates `midscene-node-spec.connect.md` after each dependency installation. If lifecycle scripts are disabled, run `{{RUN_NODES_COMMAND}}` manually.

Copy `.env.example` to `.env`, then choose and configure a model using the [supported models and setup guide](https://www.midscenejs.com/model-api-setup.html). Do not commit `.env` to your repository; inject the model configuration as environment variables in CI.

After configuring `.env`, run `{{VERIFY_MODEL_COMMAND}}` from the project directory to check model connectivity and Midscene compatibility. This check does not require a running device server. If it fails, see [Model debugging and observability](https://www.midscenejs.com/model-debugging-observability.html) before running tests.

Start your device server first using [Connect any UI](https://www.midscenejs.com/midscene-connect.html) (for example, `npx @midscene/connect serve ./your-device.mjs`). Set `MIDSCENE_CONNECT_URL` (defaults to `http://127.0.0.1:5820`) and, if authentication is enabled, `MIDSCENE_CONNECT_TOKEN` in `.env`.

`cases/smoke.yaml` runs a minimal screen check with `aiAssert` and `aiAsk`. Replace or expand it with your own YAML test cases. Custom actions defined on the served device are available to `aiAct`, can be called directly via the built-in `action` Node (`action: { name, params }`), or can be wrapped with `defineNode` in `midscene.config.ts`.

Run tests with `{{TEST_COMMAND}}`. Read `midscene-node-spec.connect.md` for the available Nodes and their inputs.

After changing Node registrations in `midscene.config.ts`, run `{{RUN_NODES_COMMAND}}` to refresh the spec. This loads the configuration without connecting to a device or running tests. Extension factories must only acquire runtime resources inside Node execution.

Tests run serially and stop after the first failed case (`test.bail: 1`). Reports are saved and client connections are released on failure while the device server keeps running. Reports are written to `midscene_run/report/`; structured results and diagnostic records are saved in `midscene_run/test-results/<runId>/`. Set `MIDSCENE_RUN_DIR` to change the artifact root.

Each test file creates its own Agent through `fileSetup` and releases it afterward. The Project is limited to one file at a time because this starter connects to a single served device. Before increasing the Project limit, provide independent Connect server endpoints through your resource allocator.
