export {
  type AnimationScript,
  type DumpMetaInfo,
  type ReplayScriptsInfo,
  allScriptsFromDump,
  extractDumpMetaInfo,
  generateAnimationScripts,
} from './utils/replay-scripts';
export { parseReportHtmlForReplayAsync } from './utils/replay-report-html';
export {
  DEFERRED_DELTA_IMAGE_PREFIX,
  DeferredImage,
  getCachedDeferredImageUrl,
  isDeferredImageUrl,
  prefetchDeferredImageUrls,
  registerDeferredImageResolver,
  resolveDeferredImageUrl,
  useResolvedImageSrc,
  withResolvedDeferredImageUrl,
} from './utils/deferred-image';
export type {
  DeferredImageProps,
  DeferredImageResolver,
  UseResolvedImageSrcOptions,
} from './utils/deferred-image';
export { useEnvConfig, useGlobalPreference } from './store/store';

export {
  colorForName,
  highlightColorForType,
  globalThemeConfig,
} from './utils/color';

export { EnvConfig } from './component/env-config';
export type { EnvConfigProps } from './component/env-config';
export { EnvConfigReminder } from './component/env-config-reminder';
export type { EnvConfigReminderProps } from './component/env-config-reminder';
export {
  ConfigModal,
  agentOptionsToFormValues,
  parseAgentOptionFormValues,
} from './component/config-modal';
export type {
  CommonAgentOptionFormValues,
  CommonAgentOptionKey,
  CommonAgentOptions,
  ConfigModalEnvField,
  ConfigModalProps,
  ConfigModalTab,
} from './component/config-modal';
export { NavActions } from './component/nav-actions';
export type { NavActionsProps } from './component/nav-actions';

export { Logo } from './component/logo';
export { iconForStatus, timeCostStrElement } from './component/misc';
export { useTheme } from './hooks/useTheme';
export { useServerValid } from './hooks/useServerValid';
export { useTextTruncation } from './hooks/useTextTruncation';
export {
  useSafeOverrideAIConfig,
  safeOverrideAIConfig,
} from './hooks/useSafeOverrideAIConfig';

export { PlaygroundResultView } from './component/playground-result';
export type { PlaygroundResult } from './types';
export { ServiceModeControl } from './component/service-mode-control';
export { ContextPreview } from './component/context-preview';
export { PromptInput } from './component/prompt-input';
export { Player } from './component/player';
export { Blackboard } from './component/blackboard';
export { default as ScreenshotViewer } from './component/screenshot-viewer';
export type { ScreenshotViewerMode } from './component/screenshot-viewer';

// Export playground utilities
export {
  actionNameForType,
  staticAgentFromContext,
  getPlaceholderForType,
} from './utils/playground-utils';

export {
  timeStr,
  fullTimeStrWithMilliseconds,
  filterBase64Value,
  notifyError,
} from './utils';
export type { NotifyErrorOptions } from './utils';

export { default as ShinyText } from './component/shiny-text';

// Export Universal Playground
export {
  UniversalPlayground,
  default as UniversalPlaygroundDefault,
} from './component/universal-playground';
export type {
  UniversalPlaygroundProps,
  PlaygroundSDKLike,
  StorageProvider,
  ContextProvider,
  UniversalPlaygroundConfig,
  PlaygroundBranding,
  InfoListItem,
  ExternalRunRequest,
  FormValue,
  ExecutionOptions,
  ProgressCallback,
  DeviceType,
  ExecutionUxHint,
  ExecutionUxConfig,
  PromptInputChromeConfig,
  PlaygroundExecutionStatus,
  ReportDownloadHandler,
  ReportDownloadRequest,
} from './types';

// Export storage providers (both legacy and new)
export {
  LocalStorageProvider,
  MemoryStorageProvider,
  NoOpStorageProvider,
  IndexedDBStorageProvider,
  createStorageProvider,
  detectBestStorageType,
  StorageType,
} from './component/universal-playground/providers/storage-provider';
export {
  BaseContextProvider,
  AgentContextProvider,
  StaticContextProvider,
  NoOpContextProvider,
} from './component/universal-playground/providers/context-provider';
