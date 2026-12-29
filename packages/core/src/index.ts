import { z } from 'zod';
export { getMidsceneDistanceSchema } from './distance-schema';
import Service from './service/index';
import { TaskRunner } from './task-runner';
import { getVersion } from './utils';

export {
  standardPlan,
  AiLocateElement,
  _matchEcho,
  ECHO_CONTROL_TYPES,
  ECHO_SPATIAL_RELATIONS,
  runConnectivityTest,
  getMidsceneLocationSchema,
  PointSchema,
  SizeSchema,
  RectSchema,
  TMultimodalPromptSchema,
  TUserPromptSchema,
  type TMultimodalPrompt,
  type TUserPrompt,
  type ConnectivityTestConfig,
  type ConnectivityTestResult,
  type ConnectivityCheckResultItem,
  type EchoBbox,
  type EchoControlType,
  type EchoImageSize,
  type EchoMatchImageSizes,
  type EchoMatchItem,
  type EchoMatchPayload,
  type EchoMatchRequest,
  type EchoMatchResponse,
  type EchoMatchResult,
  type EchoMatchStatus,
  type EchoPoint,
  type EchoQueryTarget,
  type EchoReferenceAnchor,
  type EchoSpatialRelation,
  type EchoUsage,
  type MatchEchoOptions,
} from './ai-model/index';

export {
  MIDSCENE_MODEL_NAME,
  type CreateOpenAIClientFn,
} from '@midscene/shared/env';

export type * from './types';
export {
  ServiceError,
  ExecutionDump,
  ReportActionDump,
  GroupedActionDump,
  type IExecutionDump,
  type IReportActionDump,
  type IGroupedActionDump,
  type ReportMeta,
  type GroupMeta,
} from './types';

export { z };

export default Service;
export { TaskRunner, Service, getVersion };

export type {
  MidsceneYamlScript,
  MidsceneYamlTask,
  MidsceneYamlFlowItem,
  MidsceneYamlConfigResult,
  MidsceneYamlConfig,
  MidsceneYamlScriptWebEnv,
  MidsceneYamlScriptAndroidEnv,
  MidsceneYamlScriptIOSEnv,
  MidsceneYamlScriptHarmonyEnv,
  MidsceneYamlTargetConfig,
  MidsceneYamlTargetKey,
  MidsceneYamlScriptEnv,
  LocateOption,
  DetailedLocateParam,
} from './yaml';

export {
  Agent,
  type AgentOpt,
  type ActOptions,
  type AiActOptions,
  type ReplayOptions,
  type GherkinStepKeyword,
  type MidsceneUsageMetrics,
  type RunGherkinScenarioOptions,
  type UsageBucket,
  createAgent,
  type UIObservation,
  type UIObserver,
  type UIObserverOption,
} from './agent';
export {
  describeElementAtPoint,
  verifyElementDescriptionAtPoint,
  verifyLocator,
  type DescribeElementAtPointOptions,
  type DescribeElementCoordinateSpace,
  type ElementDescriberRuntime,
  type VerifyElementDescriptionAtPointOptions,
} from './element-describer';
export {
  deriveEchoTargetsPath,
  loadReplayBook,
  parseEchoFrameTargetsObject,
  parseEchoFrameTargetsYaml,
  parseReplayBookObject,
  parseReplayBookYaml,
  replayBookSchema,
  replayBookStepSchema,
  resolveEchoTargetForPoint,
  toEchoReferenceAnchors,
  type EchoFrameImageMeta,
  type EchoFrameReference,
  type EchoFrameTarget,
  type EchoFrameTargets,
  type LoadedReplayBook,
  type LoadedReplayFrame,
  type ReplayBook,
  type ReplayBookMeta,
  type ReplayBookStep,
  type ReplayBookTask,
} from './replay-book';

// Dump utilities
export {
  createInlineImageResolver,
  restoreImageReferences,
  restoreReportImageReferences,
  escapeContent,
  unescapeContent,
  parseImageScripts,
  parseDumpScript,
  parseDumpScriptAttributes,
  generateImageScriptTag,
  generateDumpScriptTag,
  deriveTaskStatus,
  deriveCaseStatus,
} from './dump';
export type {
  TaskStatusFields,
  DerivedTaskStatus,
  RestoredScreenshotReference,
  StoredImageReferenceResolver,
} from './dump';
export {
  getTaskSearchArea,
  getTaskServiceDump,
} from './dump/task-service-dump';

// Report generator
export type { IReportGenerator } from './report-generator';
export { ReportGenerator, nullReportGenerator } from './report-generator';
export {
  collectDedupedExecutions,
  ReportMergingTool,
  TestRunReportAssembler,
  dedupeExecutionsKeepLatest,
  splitReportHtmlByExecution,
  exportReportArtifact,
  type ExportReportArtifactOptions,
} from './report';
export type * from './test-run-report';
export { TEST_RUN_REPORT_SCRIPT_TYPE } from './test-run-report';
export type * from './test-run-health';
export {
  calculateTestRunHealth,
  classifyTestRunCase,
} from './test-run-health';
export {
  createReportCliCommands,
  reportFileToMarkdown,
  splitReportFile,
  mergeReportFiles,
  type ConsumeReportFileAction,
  type ReportFileToMarkdownOptions,
  type ReportCliCommandDefinition,
  type ReportCliCommandEntry,
  type SplitReportFileOptions,
  type MergeReportFilesOptions,
  type MergeReportFilesResult,
} from './report-cli';

// ScreenshotItem
export { ScreenshotItem } from './screenshot-item';
export type {
  ImageUrlRef,
  ScreenshotRef,
  StoredImageRef,
} from './dump/image-reference';
export {
  ReportImageStore,
  ScreenshotStore,
} from './dump/screenshot-store';

export {
  executionToMarkdown,
  reportToMarkdown,
  type ExecutionMarkdownOptions,
  type ExecutionMarkdownResult,
  type ReportMarkdownOptions,
  type ReportMarkdownResult,
  type MarkdownAttachment,
} from './report-markdown';
