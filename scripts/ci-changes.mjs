import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Keep executable docs examples, templates and site build configuration covered.
export const isDocumentation = (file) =>
  /(^|\/)README(?:\.[\w-]+)?\.md$/i.test(file) ||
  /^[^/]+\.md$/.test(file) ||
  /^(docs\/|\.changeset\/|apps\/site\/docs\/)/.test(file);

export function needsRuntimeChecks(files) {
  return files.some((file) => !isDocumentation(file));
}

// The AI jobs exercise Core, Web, the Web CLI and Report. Keep package
// metadata, build configuration and unknown paths on the full test path.
export function needsAiChecks(files) {
  return files.some(
    (file) =>
      !isDocumentation(file) &&
      !/^(?:apps\/studio|packages\/(?:android|ios|harmony)(?:-playground)?)\/(?:src|tests)\//.test(
        file,
      ),
  );
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8' }).trimEnd();

function changedFiles(range) {
  return git('diff', '--no-renames', '--name-only', '-z', range)
    .split('\0')
    .filter(Boolean);
}

// Change detection jobs can finish out of order. Only drop an older check
// if main has advanced through another AI-relevant change. Never replace
// pending jobs by arrival order or change the SHA tested by a running job.
function supersededOnMain(head) {
  if (
    process.env.COALESCE_AI !== 'true' ||
    process.env.GITHUB_EVENT_NAME !== 'push' ||
    process.env.GITHUB_REF !== 'refs/heads/main' ||
    process.env.GITHUB_RUN_ATTEMPT !== '1'
  )
    return false;

  try {
    // checkout may pin origin/main to the event SHA even with full history.
    git('fetch', '--quiet', '--no-tags', 'origin', 'refs/heads/main');
    const tip = git('rev-parse', 'FETCH_HEAD');
    if (tip === head || git('merge-base', head, tip) !== head) return false;
    const range = `${head}..${tip}`;
    const messages = git('log', '--format=%B', range);
    if (
      /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks:\s*true/i.test(
        messages,
      )
    )
      return false;
    if (!needsAiChecks(changedFiles(range))) return false;
    console.log(`Newer AI changes on main at ${tip} supersede ${head}.`);
    return true;
  } catch (error) {
    console.warn('Unable to compare main. Keeping AI checks.', error.message);
    return false;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  let code = true;
  let ai = true;
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') {
    const base = event.pull_request?.base.sha ?? event.before;
    const head = event.pull_request?.head.sha ?? process.env.GITHUB_SHA;
    if (base && !/^0+$/.test(base)) {
      const range = event.pull_request
        ? `${base}...${head}`
        : `${base}..${head}`;
      const files = changedFiles(range);
      code = needsRuntimeChecks(files);
      ai = needsAiChecks(files) && !supersededOnMain(head);
    }
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `code=${code}\nai=${ai}\n`);
  console.log(`Runtime checks: ${code}, AI checks: ${ai}`);
}
