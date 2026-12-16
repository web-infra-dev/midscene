# Midscene Roadbook Viewer

This app owns the roadbook page, styles, JSON view, screenshot preview, and HTML template build. It is a private workspace app and is not a runtime package.

Run `pnpm exec nx build @midscene/roadbook` from the repository root to write `apps/roadbook/dist/template.html` and update the standalone CJS and ESM template modules in Core. Core builds independently. If the viewer is missing or invalid, Core keeps a placeholder. You can still replay existing roadbooks, but generating new HTML requires a built viewer.

Edit `viewer/index.html` and `viewer/json-view.mjs` to change presentation. The data protocol, validation, HTML embedding, and replay live in `packages/core/src/agent/`.

The app owns both generated template modules as Nx outputs, while Core excludes them from its cache. Report uses the same module serialization and validation rules. Core also synchronizes the modules after its own build. Use `pnpm --filter @midscene/core sync-roadbook-template` to repair them independently, or `node scripts/validate-core-roadbook-template.mjs` to validate them. Restart running Node processes to load updated modules.

## Generate and replay a roadbook

Build Core and Roadbook with `pnpm exec nx run-many -t build -p @midscene/core @midscene/roadbook`, configure a Midscene model and run the experimental generator from the repository root.

```sh
node apps/roadbook/scripts/generate-roadbook.mjs <report.html> [executionId]
```

Use a trusted local report. If it contains multiple aiAct executions, run the command without an ID to list the choices. The generator reuses the recorded targets, actions and screenshots. It sends the original instruction, action logs, target descriptions and parameters (including input values) to the model in one request for step descriptions. Review the resulting `<report>.story.html` next to the report before replaying. Existing files are never overwritten.

Replay requires both a default model and a dedicated Replay model, even with `maxFallbacks: 0`. Configure both through environment variables or in the same Agent `modelConfig` object. When supplied, `modelConfig` isolates the Agent from global model settings. Replay never uses the default model for matching.

| Setting | Description |
| --- | --- |
| `MIDSCENE_REPLAY_MODEL_NAME` | Required Echo deployment name |
| `MIDSCENE_REPLAY_MODEL_BASE_URL` | Required service base URL. The SDK appends `/chat/completions`. |
| `MIDSCENE_REPLAY_MODEL_FAMILY` | Required. Set to `echo`. |
| `MIDSCENE_REPLAY_MODEL_API_KEY` | Required if the service uses authentication |
| `MIDSCENE_REPLAY_MODEL_TIMEOUT` | Per-request timeout in milliseconds. Defaults to 60000. Set to 0 to disable. |
| `MIDSCENE_REPLAY_MODEL_RETRY_COUNT` | Defaults to one retry. Set to 0 to disable. |
| `MIDSCENE_REPLAY_MODEL_RETRY_INTERVAL` | Delay between retries in milliseconds. Defaults to 2000. |

Open the starting page with a Puppeteer or Playwright agent and pass the absolute path to the roadbook.

```ts
await agent.replay(absoluteRoadbookPath, {
  fallbackStrategy: 'path-first',
  maxFallbacks: 2,
});
```

By default, `path-first` asks AI to complete only the interrupted step, then resumes replay at the next step. With `goal-first`, AI takes over the rest of the task. Omit `maxFallbacks` for unlimited handoffs or set it to `0` to fail immediately when a handoff is needed.
