# Report e2e coverage

Report e2e tests exercise core user workflows against generated reports with real Agent recordings. Run `pnpm --filter @midscene/report e2e` with model credentials configured. The command builds the report and CLI, generates fixtures, and runs all YAML suites through Midscene Test before summarizing failures. The project sets `test.bail: 0` so a failed Case does not prevent later files from running. Any failed suite still makes the command fail.

The config is `apps/report/midscene.config.ts`. Its directory is the test root, so `e2e/*.yaml` selects the suites and default artifacts stay under `apps/report/midscene_run/`.

## Development principle

Report development, review and testing prioritize core workflows and data correctness. Keep routine iterations focused on whether users can read results, navigate Cases and inspect failures and evidence. Spacing, colors, borders, shadows, corner radii, icon appearance and exact dimensions should not become default acceptance criteria or trigger repeated validation unless an explicit design requirement calls for them.

Content clipping, overlap, scrolling or keyboard problems that hide important information or block an action are functional defects. Test the affected workflow with concise outcome assertions. Purely cosmetic changes generally do not need automated assertions; avoid moving fragile style checks from e2e into unit tests.

The repository-wide policy is documented in [Report Development and Test Scope](../../../CONTRIBUTING.md#report-development-and-test-scope).

## Outcome semantics

Use final outcomes everywhere: Passed, Failed and Not run. Passed includes Cases that recover after earlier failed attempts. The run summary popover’s “passed after retry” count and the retry badges in the overview describe earlier attempts. Each Case counts once. Project groups and counts follow the same rule. The overview table shows the selected Project; the run summary popover includes all Projects. Opening a passed Case shows its final attempt, while Attempts retains access to failed executions. Whole-file recovery remains in File attention and the Project warning; an always-passing Case does not inherit that warning. File and Project scope errors remain failures independently of their Case pass rates.

## What belongs here

- Load Agent, merged, legacy YAML and native Test reports.
- Search and expand the Project / File / Case hierarchy, preserve report File order, and switch between compact and detailed step summaries.
- Navigate between Cases and preserve overview state, including browser history.
- Inspect retries, setup/cleanup failures, errors and cumulative Case token usage, including the model usage tooltip.
- Inspect recordings, screenshots, JSON, task information and runtime events.
- Use playback, model details, theme switching and the mobile Steps/Player flow.

Keep assertions short and describe the observable result of an action. Locators should include enough context to distinguish overlapping controls, such as Replay all tasks versus the single-task Replay tab, or the Case picker versus the execution steps list. Assert File order through the resulting rows. Use exact fixture values for data correctness, independently of their visual arrangement.

When asserting that content disappears, name the region and the exact data that should disappear. Compact hides Case step timelines, step and attempt counts, and screenshot previews; the File pass-rate bar, Case duration and Retry badge remain. Avoid broad phrases such as “statistics are hidden” or “normal columns”. Check the failure screenshot before assuming an action failed.

Local and CI runs may use different models. Record the model name with results; a local pass with another model does not establish that CI passes. Validate the final change in the CI model environment as well.

Verify view switches through their content, such as screenshot capture information or structured JSON, rather than the visual selected state of a tab. For responsive icon-only actions, exercise the action and verify its result instead of requiring a visible text label.

Do not depend on a full source path or filename being visible: CI paths can be long and intentionally truncated. Locate a File through its Project and hierarchy when its name is not the behavior under test. Before interacting with controls covered by a hover preview, move the pointer to a neutral target such as the Case title. Distinguish the selected Step's Record / Details tabs from controls inside its embedded Agent recording; use `deepLocate` when the target needs closer inspection.

Retain `aiAssert`, `aiTap`, `aiHover` and related AI coverage. Reserve JavaScript for browser integration that needs deterministic checks, such as history/hash changes, Case picker search focus and Escape restoration, or comparing a value before and after navigation. Avoid assertions about CSS classes, colors, borders, spacing, dimensions and screenshot coordinates.

Put aggregation rules, serialization limits, state transitions and functional calculations in the nearest unit tests. Add e2e coverage when browser integration or a user workflow is necessary. Each scenario should cover one workflow; avoid repeating the same navigation and visual checks across suites.

Generated fixtures belong in ignored `dist/`. Keep the static pages unchanged during a run; concurrent builds clean that directory. When another build must run concurrently, copy the generated static pages to a temporary directory and adjust the static server's path in `midscene.config.ts` to serve that snapshot.

### Concurrent CI execution

CI runs the complete YAML suite on one machine, with at most three files active.
Each file has its own context, Page and Agent; only the browser and static server
are shared. Steps inside a file remain sequential. New YAML files are discovered
automatically, and all results appear in one native report. AI assertions and
retry settings are unchanged. Local runs use the same concurrency limit.

Builds, fixtures and tests use one checkout. Ordinary events check out the event
SHA; manual runs resolve the selected branch once. A failed-job rerun rebuilds
its fixtures and runtime, so it does not depend on an expiring shared artifact.
