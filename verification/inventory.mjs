// Run from the repository root. Each JSONL record describes a lexical scope.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);
const summary = {
  tracked: files.length,
  parsed: 0,
  scopes: 0,
  entries: 0,
  excludedByExtension: {},
};
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const fieldsOnly = process.argv.includes('--fields');
const candidates = new Map();
const jsSource = (file) =>
  /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);
const program = fieldsOnly
  ? ts.createProgram(files.filter(jsSource), {
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
      noResolve: true,
      noLib: true,
      target: ts.ScriptTarget.Latest,
    })
  : undefined;
const checker = program?.getTypeChecker();

// Resolve in-repo storage where TypeScript has a declaration. For dynamically
// typed receivers keep the exact expression local to its file.
function field(node, file) {
  const reference = ts.isPropertyAccessExpression(node) ? node.name : node;
  const decl = checker.getSymbolAtLocation(reference)?.valueDeclaration;
  if (!decl) return `${file}#${node.getText().slice(0, 160)}`;
  const source = decl.getSourceFile();
  return `${source.fileName}:${1 + source.getLineAndCharacterOfPosition(decl.getStart(source)).line}#${reference.getText()}`;
}
const mutators = new Set([
  'add',
  'clear',
  'delete',
  'set',
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'reverse',
  'sort',
  'abort',
  'resolve',
  'reject',
]);
function mark(key, group, entry) {
  if (!candidates.has(key))
    candidates.set(key, { key, changes: [], decisions: [] });
  candidates.get(key)[group].push(entry);
}
for (const file of files) {
  if (!jsSource(file)) {
    const ext = file.split('/').pop().split('.').pop();
    summary.excludedByExtension[ext] =
      (summary.excludedByExtension[ext] ?? 0) + 1;
    continue;
  }
  const source = program
    ? program.getSourceFile(file)
    : ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
  if (source.parseDiagnostics.length)
    throw new Error(`Could not parse ${file}`);
  summary.parsed++;
  const line = (node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const brief = (node) =>
    node?.getText(source).replace(/\s+/g, ' ').slice(0, 160);
  const scopes = [];
  function scope(name, node) {
    const value = { file, line: line(node), name, sites: [] };
    scopes.push(value);
    return value;
  }
  function walk(node, owner, guards) {
    if (ts.isFunctionLike(node) && node.body) {
      const parent = node.parent;
      const call = ts.isCallExpression(parent)
        ? brief(parent.expression)
        : undefined;
      const event =
        call && ts.isStringLiteralLike(parent.arguments[0])
          ? brief(parent.arguments[0])
          : '';
      const name =
        brief(node.name ?? parent.name) ??
        (call ? `${call}(${event})` : '<callback>');
      walk(node.body, scope(name, node), []);
      return;
    }
    function site(kind, expression) {
      owner.sites.push({
        line: line(node),
        kind,
        expression,
        ...(guards.length ? { guards } : {}),
      });
      summary.entries++;
    }
    if (fieldsOnly) {
      const entry = { file, line: line(node), command: owner.name };
      const change = (target, effect) =>
        mark(field(target, file), 'changes', { ...entry, effect, guards });
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        change(node.left, brief(node));
      if (
        (ts.isPrefixUnaryExpression(node) ||
          ts.isPostfixUnaryExpression(node)) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
          node.operator,
        )
      )
        change(node.operand, brief(node));
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        mutators.has(node.expression.name.text)
      )
        change(node.expression.expression, brief(node));
      if (ts.isDeleteExpression(node)) change(node.expression, brief(node));
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const setter = checker.getSymbolAtLocation(
          node.expression,
        )?.valueDeclaration;
        if (
          setter &&
          ts.isBindingElement(setter) &&
          ts.isArrayBindingPattern(setter.parent) &&
          setter.parent.elements[1] === setter &&
          ts.isBindingElement(setter.parent.elements[0]) &&
          /(?:^|\.)useState(?:<|\()/.test(
            setter.parent.parent.initializer?.getText() ?? '',
          )
        ) {
          change(setter.parent.elements[0].name, brief(node));
        }
      }
      const decision = ts.isConditionalExpression(node)
        ? node.condition
        : ts.isForStatement(node)
          ? node.condition
          : ts.isIfStatement(node) ||
              ts.isSwitchStatement(node) ||
              ts.isWhileStatement(node) ||
              ts.isDoStatement(node)
            ? node.expression
            : undefined;
      if (decision) {
        const seen = new Set();
        const read = (child) => {
          if (ts.isIdentifier(child)) {
            const target =
              ts.isPropertyAccessExpression(child.parent) &&
              child.parent.name === child
                ? child.parent
                : child;
            seen.add(field(target, file));
          }
          ts.forEachChild(child, read);
        };
        read(decision);
        for (const key of seen)
          mark(key, 'decisions', { ...entry, condition: brief(decision) });
      }
    }
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const condition = ts.isIfStatement(node)
        ? node.expression
        : node.condition;
      const key = brief(condition);
      site('guard', key);
      walk(condition, owner, guards);
      walk(node.thenStatement ?? node.whenTrue, owner, [...guards, key]);
      const other = node.elseStatement ?? node.whenFalse;
      if (other) walk(other, owner, [...guards, `!(${key})`]);
      return;
    }
    if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
      const value = brief(node.expression) ?? 'default';
      const label = `switch(${brief(node.parent.parent.expression)}) case ${value}`;
      site('case', label);
      guards = [...guards, label];
    } else if (ts.isIterationStatement(node, false)) {
      site(
        'loop',
        brief(node.condition ?? node.expression) ?? ts.SyntaxKind[node.kind],
      );
    } else if (ts.isBinaryExpression(node)) {
      if (
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        site('write', brief(node));
      else if (['&&', '||', '??'].includes(node.operatorToken.getText(source)))
        site('short-circuit', brief(node.left));
    } else if (
      (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) &&
      node.initializer
    ) {
      site('initialize', brief(node));
    } else if (
      ts.isPrefixUnaryExpression(node) ||
      ts.isPostfixUnaryExpression(node)
    ) {
      if (
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
          node.operator,
        )
      )
        site('write', brief(node));
    } else if (ts.isDeleteExpression(node))
      site('delete', brief(node.expression));
    else if (ts.isCallExpression(node)) site('call', brief(node.expression));
    else if (ts.isAwaitExpression(node)) site('await', brief(node.expression));
    else if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) {
      site(
        ts.isReturnStatement(node) ? 'return' : 'throw',
        brief(node.expression),
      );
    }
    ts.forEachChild(node, (child) => walk(child, owner, guards));
  }
  walk(source, scope('<module>', source), []);
  if (!fieldsOnly) for (const record of scopes) emit(record);
  summary.scopes += scopes.length;
}
if (fieldsOnly) {
  summary.candidateFields = 0;
  for (const candidate of candidates.values()) {
    if (!candidate.changes.length || !candidate.decisions.length) continue;
    emit(candidate);
    summary.candidateFields++;
  }
}
process.stderr.write(`${JSON.stringify(summary, null, 2)}\n`);
