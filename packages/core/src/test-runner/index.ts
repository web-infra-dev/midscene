/**
 * Parser-neutral Test Runner execution primitives shared by core YAML
 * compatibility and `@midscene/test`.
 *
 * @internal This is a package-internal integration surface, not a user-facing
 * replacement for `@midscene/test`.
 */
export * from './engine';
export * from './errors';
export * from './execution-record';
export * from './node';
export * from './parser/normalize';
export * from './parser/document-format';
export * from './parser/types';
export * from './project';
export * from './step-references';
export * from './step-outputs';
export * from './reporting/types';
export * from './reporting/test-plan';
export * from './reporting/sanitize';
export * from './reporting/test-run-report';
export {
  collectTestRunReportMetrics,
  sumTestRunReportMetrics,
} from './reporting/metrics';
export * from './reporting/execution-record';
