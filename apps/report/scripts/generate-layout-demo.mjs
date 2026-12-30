// Build an explicitly synthetic copy for long-title and many-attempt UI checks.
// Usage: node apps/report/scripts/generate-layout-demo.mjs [source-directory] [output-directory]
import fs from 'node:fs/promises';
import path from 'node:path';
import { escapeScriptTag } from '@midscene/shared/utils';

const source = path.resolve(
  process.argv[2] ?? 'midscene_run/studio-preview/report',
);
const destination = path.resolve(
  process.argv[3] ?? 'midscene_run/studio-preview/report-layout-demo',
);
if (source === destination)
  throw new Error('Layout demo must not overwrite its source report.');
await fs.cp(source, destination, { recursive: true });
const manifest = JSON.parse(
  await fs.readFile(path.join(destination, 'report.json'), 'utf8'),
);
const runnerPath = path.join(destination, manifest.runner);
const dump = JSON.parse(await fs.readFile(runnerPath, 'utf8'));
const testCase = dump.projects[0].documents[0].cases[0];
const [first, final] = testCase.attempts;
if (!first || !final) throw new Error('Expected a report with two attempts.');
testCase.name =
  '[Layout demo · 8 attempts] 超长用例标题：搜索无线耳机、校验商品信息、加入购物车并核对最终状态，同时验证多次重试与报告导航在窄屏和宽屏下都可以正常操作';
const synthetic = Array.from({ length: 6 }, (_, index) => {
  const attempt = structuredClone(first);
  const nextId = `layout-demo-attempt-${index + 2}`;
  attempt.attemptId = nextId;
  attempt.attemptIndex = index + 1;
  for (const step of [
    ...attempt.beforeEach,
    ...attempt.steps,
    ...attempt.afterEach,
  ]) {
    step.id = step.id.replace(first.attemptId, nextId);
    for (const event of step.operations?.events ?? []) {
      event.stepId = step.id;
      event.scopeId = nextId;
      event.operationId = `${nextId}:${event.operationId}`;
    }
  }
  return attempt;
});
final.attemptIndex = 7;
testCase.attempts = [first, ...synthetic, final];
const json = JSON.stringify(dump);
await fs.writeFile(runnerPath, json);
// Older directories only have the external runner. Update the snapshot when present.
const entry = path.join(destination, manifest.entry);
const html = await fs.readFile(entry, 'utf8');
const preview = html.replace(
  /(<script type="midscene_test_run_dump">)[\s\S]*?<\/script>/,
  (_, open) => `${open}\n${escapeScriptTag(json)}\n</script>`,
);
if (preview !== html) await fs.writeFile(entry, preview);
console.log(`Synthetic layout demo: ${destination}`);
