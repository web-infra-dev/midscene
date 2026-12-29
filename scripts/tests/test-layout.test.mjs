import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from '@rstest/core';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../', import.meta.url));

function* unitTests() {
  for (const group of ['packages', 'apps']) {
    for (const project of readdirSync(join(root, group))) {
      for (const dir of ['tests', 'src']) {
        const path = join(root, group, project, dir);
        if (existsSync(path)) yield* testFiles(path, dir === 'tests');
      }
    }
  }
}

function* testFiles(dir, suiteRoot = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (suiteRoot && ['integration', 'e2e', 'ai'].includes(entry.name))
        continue;
      if (['fixtures', '__snapshots__', 'node_modules'].includes(entry.name))
        continue;
      yield* testFiles(path);
    } else if (/\.test\.(?:tsx?|mjs)$/.test(entry.name)) {
      yield path;
    }
  }
}

// Check direct calls only. Importing a browser type or mocking an adapter is
// normal in a unit test. Comments and code embedded in test inputs are ignored.
it('checks that unit suites exercise real modules and isolate external resources', () => {
  const violations = [];
  for (const file of unitTests()) {
    const name = relative(root, file);
    const imports = new Set();
    const mocks = new Set();
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
    );
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const target = node.expression.getText(source);
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) {
          if (target === 'rs.mock') mocks.add(arg.text);
          if (target === 'require' || target === 'import')
            imports.add(arg.text);
        }
        if (
          /^(?:puppeteer|chromium|firefox|webkit)\.launch(?:PersistentContext)?$|\.listen$/.test(
            target,
          )
        ) {
          violations.push(`${name} calls ${target}`);
        }
      }
      if (ts.isImportDeclaration(node)) {
        // Type-only suites exercise production contracts in type-check:tests.
        if (
          !node.importClause?.isTypeOnly ||
          !/^(node:)?child_process$/.test(node.moduleSpecifier.text)
        )
          imports.add(node.moduleSpecifier.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    const [group, project] = name.split(sep);
    for (const mod of imports) {
      if (mod.startsWith('.')) {
        const [targetGroup, targetProject, folder] = relative(
          root,
          resolve(dirname(file), mod),
        ).split(sep);
        if (
          ['apps', 'packages'].includes(targetGroup) &&
          folder === 'src' &&
          (targetGroup !== group || targetProject !== project)
        ) {
          violations.push(
            `${name} reaches into ${mod}. Test the owning package there or use its public exports.`,
          );
        }
      }
      if (
        ['child_process', 'node:child_process'].includes(mod) &&
        !mocks.has(mod)
      ) {
        violations.push(`${name} imports ${mod}`);
      }
    }
    if (imports.size === 1 && imports.has('@rstest/core')) {
      violations.push(`${name} only imports the test runner`);
    }
  }
  expect(
    violations,
    'Import the module under test. Move real external resources to tests/integration or mock them.',
  ).toEqual([]);
});

// Selecting the device suite must not leave a second, AI-only skip condition
// inside a smoke test. Platform and emulator availability checks still apply.
it('keeps device smoke tests independent of the AI runner', () => {
  for (const project of ['android', 'ios', 'computer']) {
    const tests = join(root, 'packages', project, 'tests', 'e2e');
    for (const file of testFiles(tests)) {
      expect(readFileSync(file, 'utf8'), relative(root, file)).not.toMatch(
        /process\.env\.(?:MIDSCENE_TEST_SCOPE|AI_TEST_TYPE|AITEST|CLI_E2E)\b/,
      );
    }
  }
});
