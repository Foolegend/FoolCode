/**
 * Declarations for `coreTypes.generated.js`.
 *
 * The generated module is a reconstruction stub (a Proxy) whose named
 * exports do not exist, so `export * from './coreTypes.generated.js'` in
 * coreTypes.ts yields nothing. Declare the generated SDK types here —
 * permissive on purpose, same rationale as src/types/message.ts.
 *
 * Type-only: no runtime cost.
 */
export type SDKMessage = any
export type SDKUserMessage = any
export type SDKUserMessageReplay = any
export type SDKAssistantMessage = any
export type SDKAssistantMessageError = any
export type SDKResultMessage = any
export type SDKCompactBoundaryMessage = any
export type SDKRateLimitInfo = any
export type SDKPermissionDenial = any
export type SDKSessionInfo = any
export type SDKStatus = string
export type ModelUsage = any
export type ModelInfo = any
export type ApiKeySource = string

export type PermissionMode = any
export type PermissionResult = any
export type PermissionUpdate = any

export type HookInput = any
export type NotificationHookInput = any
export type UserPromptSubmitHookInput = any
export type PreToolUseHookInput = any
export type PostToolUseHookInput = any
export type PostToolUseFailureHookInput = any
export type PermissionRequestHookInput = any
export type PermissionDeniedHookInput = any
export type SessionStartHookInput = any
export type SessionEndHookInput = any
export type StopHookInput = any
export type StopFailureHookInput = any
export type SubagentStartHookInput = any
export type SubagentStopHookInput = any
export type PreCompactHookInput = any
export type PostCompactHookInput = any
export type SetupHookInput = any
export type TeammateIdleHookInput = any
export type TaskCreatedHookInput = any
export type TaskCompletedHookInput = any
export type ConfigChangeHookInput = any
export type CwdChangedHookInput = any
export type FileChangedHookInput = any
export type InstructionsLoadedHookInput = any
export type ElicitationHookInput = any
export type ElicitationResultHookInput = any

/**
 * Declared as open interfaces rather than `any` so the sync/async type guards
 * keep their union shape: narrowing a bare `any` union member can collapse to
 * `never` in the false branch.
 */
export interface SyncHookJSONOutput {
  async?: boolean
  [key: string]: any
}
/** Async responses are a narrower form of the sync shape. */
export interface AsyncHookJSONOutput extends SyncHookJSONOutput {
  async: true
}
export type HookJSONOutput = SyncHookJSONOutput | AsyncHookJSONOutput

export type McpServerStatus = any
export type McpServerConfigForProcessTransport = any
export type RewindFilesResult = any
