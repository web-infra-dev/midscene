# AGENTS.md

Canonical instructions for coding agents in this repository. `CLAUDE.md`
should point here instead of duplicating rules.

## Design Principles

- Throw errors instead of returning blank values when something goes wrong.
- Report dump serialization format (`ScreenshotRef`, `ReportActionDump` JSON)
  does not need backward compatibility with older formats. Old report files are
  disposable and can be regenerated, so do not add legacy-format shims when
  changing the serialization schema.
- For warning logs in package code, prefer `getDebug(topic, { console: true })`
  over direct `console.warn(...)` so console output and Midscene log files stay
  aligned.

## Default Workflow

- NEVER force push anything unless you are explicitly told to do so.
- Use `pnpm` only. The workspace requires Node
  `^20.19.0 || ^22.12.0 || >=24.0.0` and pnpm
  `>=9.3.0`.
- Read `CONTRIBUTING.md` before local development. Dev/build workflows,
  app-local dev servers, and report rebuild troubleshooting are maintained
  there to avoid duplication.
- When changing artifact paths, recording, publication, exports, or logging, read
  [the artifact and logging conventions](./CONTRIBUTING.md#artifact-and-logging-conventions).
- Before creating a commit or updating a PR, run `pnpm run lint` from the
  repository root.
- For code changes, run the smallest relevant Nx target for each touched
  project instead of defaulting to full monorepo validation.
- AI tests require some environment variables like `MIDSCENE_MODEL_BASE_URL` to be set.

## AI CI Workflows

- Run CI test commands that call real models through
  `./.github/actions/ai-ci`. Keep the Node connection policy centralized in
  that action instead of duplicating it in workflows. Use `shell: pwsh` for
  Windows commands and `shell: bash` for Linux/macOS commands.
- When a third-party action launches model tests (such as the Android emulator
  runner), run the AI CI action first without a command and explicitly pass its
  `node-options` output to the third-party action's `NODE_OPTIONS` environment
  variable.
- When adding or updating path filters for AI workflows, include
  `.github/actions/ai-ci/**` so changes to the shared action trigger those tests.

## Change Rules That Actually Matter

- Add or update tests when behavior changes. Start with the nearest unit test
  suite; use AI tests or e2e only when the change actually depends on model
  behavior or browser/device integration.
- Report app e2e tests under `apps/report/e2e` are also dogfooding Midscene's
  AI capabilities. Do not stabilize them by replacing core `aiAssert`,
  `aiTap`, `aiHover`, or similar coverage with raw DOM-only `javascript`
  checks unless the test is explicitly meant to validate DOM plumbing. For
  `apps/report/e2e/report-single.yaml`, keep the report loading assertions on
  `aiAssert`; if they are flaky, improve the prompt, timing, or fixture while
  preserving `aiAssert` coverage.
- Follow the Report development and test scope in
  `CONTRIBUTING.md#report-development-and-test-scope`: prioritize core workflows
  and data correctness, and avoid making incidental visual details default
  test or review gates. Usability defects that block those workflows still need
  coverage.
- Do not hand-edit generated output under `dist/` or `apps/site/doc_build/`.
- When changing shared packages or exported entry points, run a focused build
  for the affected project before finishing.

## Commit And PR Rules

- Commits must follow Conventional Commits with a required scope.
- Scope values come from directory names under `apps/` and `packages/`, plus
  shared scopes in `commitlint.config.js` such as `workflow`, `llm`,
  `playwright`, `puppeteer`, and `bridge`.
- Important mismatch: use `web-integration` as the commit scope for changes
  under `packages/web-integration`, even though the published package name is
  `@midscene/web`.
- Important mismatch: use `site` as the commit scope for `apps/site`, even
  though the Nx project name is `doc`.
- In PR summaries, list the actual validation commands you ran.

## Docs And I18n

- Treat user-facing docs as bilingual by default.
- If you edit `README.md`, update `README.zh.md` in the same change.
- If you edit `apps/site/docs/en/**`, inspect and update the corresponding
  file under `apps/site/docs/zh/**`. Do the same in the opposite direction.
- The English and Chinese trees are not perfectly mirrored. If the counterpart
  file does not exist, decide whether to add it or call out the intentional
  gap in your final summary.
- Before editing site copy, read `apps/site/agents.md` for terminology rules.
  It already documents translation constraints such as keeping `API Key` and
  `Agent` untranslated in Chinese where appropriate.

### Upgrading recommended models

`apps/site/docs/{en,zh}/model-selection.mdx` and
`apps/site/docs/{en,zh}/model-api-setup.mdx` are the source of truth for
which models we recommend and the exact model/family strings. When the
recommended models or their versions change (e.g. `qwen3-vl` → `qwen3.x`,
`gemini-3-flash` → `gemini-3.5-flash`), update the strategy/config docs first,
then propagate the new model names to every place that markets the supported
model list:

- `README.md` and `README.zh.md` (the model list in the "Choose models for
  your needs and budget" section).
- The homepage model option card: `modelSupportedDesc` in
  `apps/site/theme/i18n/enUS.ts` and `apps/site/theme/i18n/zhCN.ts`.
- The Get started model picker: `llms` and `llmLabels` in
  `apps/site/theme/components/get-started-plan.ts`, plus the shared cards
  under `apps/site/docs/{en,zh}/common/model-cards/`.

Keep these spots in sync and consistent with the strategy/config docs.
Leave historical references in `changelog.mdx` alone, and keep illustrative
"newer beats older" comparisons in `faq.md` intact. Remember README and
homepage are bilingual: update the en/zh counterparts in the same change.

## Validation Guidance

- Check the target package's test script and config before reusing saved commands.
  Inspect the result before issuing the test command. Do not batch a
  package check and an unverified runbook command in the same shell call.
  For a single Rstest unit file, use a package-relative filter such as
  `pnpm -C packages/core exec rstest run tests/unit-test/task-builder.test.ts`.
  Confirm that the requested file ran. AI suites have separate targets.
- In linked worktrees, resolve hooks with `git rev-parse --git-path hooks`.
  The checkout's `.git` can be a file.
- Run Node dependency probes from the package declaring the dependency.
  For example, check Playwright from `packages/web-integration`.
- In zsh, use `find` with quoted patterns for optional files. An unmatched
  glob can fail even when the last command in a pipeline reports success.
- Check installed CLI help before reusing unfamiliar flags and JSON fields.
  For GitHub PR totals use `gh pr view <number> --json additions,deletions`.
  For a run attempt use `gh run view <id> --json attempt`.

- Docs-only change: usually `pnpm run lint` is enough.
- Single-package code change: run `pnpm run lint` plus the smallest relevant
  `pnpm exec nx test <project>` and, if exports/build wiring changed,
  `pnpm exec nx build <project>`.
- Cross-package runtime or build-system change: run `pnpm run lint` and say
  explicitly if broader validation is still outstanding.

When a saved command refers to a path, check whether it is a file or
directory before appending a glob. Read a file directly. Use a quoted
find pattern for optional children of a directory.
