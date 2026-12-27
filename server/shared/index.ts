export { appendFilesInputTag, buildCodexInputItems, normalizeImageDescriptors } from './image-attachments.js';
export {
  buildCloudCliSessionName,
  buildDefaultProviderCurrentActiveModel,
  clearCodexThreadLock,
  createCompleteMessage,
  createNormalizedMessage,
  getAntigravityHomeDirs,
  isPlaceholderProviderModel,
  isUntitledSessionName,
  parseTimestampMillis,
  readObjectRecord,
  readOptionalString,
  stripAnsiSequences,
} from './utils.js';
export type {
  AnyRecord,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from './types.js';
export type { IProviderModels } from './interfaces.js';

// Database and Providers share the persisted session-pin summary contract.
export type { SessionPinRecord } from './types.js';
// Providers uses these shared request payloads, validators and response helpers.
export type { CustomProviderModelEffort, CustomProviderModelInput, LLMProvider, McpScope, McpTransport, ProviderSkillCreateFile, ProviderSkillCreateInput, UpsertProviderMcpServerInput } from './types.js';
export { AppError, asyncHandler, createApiSuccessResponse, SIDE_QUESTION_ID_PATTERN } from './utils.js';

// Providers uses the shared history and runtime summary contracts through this barrel.
export type { BackgroundTaskSummary, ClearedContextSegment, FetchHistoryOptions, FetchHistoryResult, NormalizedMessage, WorkflowAgentActivity } from './types.js';
export { sliceTailPage } from './utils.js';

// Session persistence uses canonical path normalization and fork/history metadata.
export { normalizeProjectPath } from './utils.js';
export type { RecentSessionRunningHint, SessionForkAncestor } from './types.js';

// Providers uses Bedrock catalog types and geography formatting for model discovery.
export { formatBedrockGeography } from './utils.js';
export type { BedrockFoundationModel, BedrockInferenceProfile, BedrockTarget } from './types.js';

// Assets uses read-only root and workspace containment checks when serving local inline images.
export { resolvePathUnderRoots, resolveReadOnlyRootPath, WORKSPACES_ROOT } from './utils.js';

// Server bootstrap, Relay, and CLI share the default Airhelm Relay endpoint.
export { DEFAULT_RELAY_URL } from './utils.js';
