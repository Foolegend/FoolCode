/**
 * Message types — placeholder for a module missing from the snapshot.
 *
 * The upstream snapshot ships without `src/types/message.ts`, but over a
 * hundred files import it for types only. Every one of them reported
 * "Cannot find module" and the imported names fell back to `any`, so the
 * message layer was effectively unchecked.
 *
 * The real upstream definitions cannot be recovered from the snapshot: the
 * message shapes are built in code that did not survive (most of the
 * `createXxxMessage()` constructors sit next to the missing types), and the
 * surviving call sites disagree about them. Reconstructing them by hand
 * produced *misleading* errors — property accesses flagged against invented
 * shapes rather than the real ones — which is worse than no types at all.
 *
 * So the types below keep the discriminants precise (so `msg.type === 'x'`
 * still narrows the union the way the code expects) while leaving the
 * remaining fields open. Restoring the real shapes is a job for whoever has
 * the upstream source: drop them in here and the type checker starts working
 * on the message layer again.
 *
 * Nothing here has a runtime cost: every export is a type.
 *
 * Note: these are declared as interfaces rather than intersections on
 * purpose — in `{ [k: string]: any } & { type: 'user' }` the index signature
 * widens `type` to `any`, which breaks discriminant narrowing.
 */

/** Every message discriminator the code switches on. */
export type MessageType =
  | 'user'
  | 'assistant'
  | 'system'
  | 'attachment'
  | 'progress'
  | 'hook_result'
  | 'tombstone'
  | 'grouped_tool_use'
  | 'collapsed_read_search'
  | 'tool_use_summary'
  | 'stream_event'
  | 'stream_request_start'

export type SystemMessageSubtype =
  | 'informational'
  | 'permission_retry'
  | 'bridge_status'
  | 'scheduled_task_fire'
  | 'stop_hook_summary'
  | 'turn_duration'
  | 'away_summary'
  | 'memory_saved'
  | 'agents_killed'
  | 'api_metrics'
  | 'local_command'
  | 'compact_boundary'
  | 'microcompact_boundary'
  | 'api_error'

export type SystemMessageLevel = 'info' | 'warning' | 'error' | 'suggestion'

export type PartialCompactDirection = 'from' | 'to' | 'up_to'

export type MessageOrigin =
  | { kind: 'human' }
  | { kind: 'coordinator' }
  | { kind: 'task-notification' }
  | { kind: 'channel'; server: string }

// --- message types ----------------------------------------------------------

export interface UserMessage {
  type: MessageType
  [key: string]: any
}

export interface AssistantMessage {
  type: MessageType
  [key: string]: any
}

export interface SystemInformationalMessage {
  type: MessageType
  subtype: 'informational'
  [key: string]: any
}

export interface SystemPermissionRetryMessage {
  type: MessageType
  subtype: 'permission_retry'
  [key: string]: any
}

export interface SystemBridgeStatusMessage {
  type: MessageType
  subtype: 'bridge_status'
  [key: string]: any
}

export interface SystemScheduledTaskFireMessage {
  type: MessageType
  subtype: 'scheduled_task_fire'
  [key: string]: any
}

export interface SystemStopHookSummaryMessage {
  type: MessageType
  subtype: 'stop_hook_summary'
  [key: string]: any
}

export interface SystemTurnDurationMessage {
  type: MessageType
  subtype: 'turn_duration'
  [key: string]: any
}

export interface SystemAwaySummaryMessage {
  type: MessageType
  subtype: 'away_summary'
  [key: string]: any
}

export interface SystemMemorySavedMessage {
  type: MessageType
  subtype: 'memory_saved'
  [key: string]: any
}

export interface SystemAgentsKilledMessage {
  type: MessageType
  subtype: 'agents_killed'
  [key: string]: any
}

export interface SystemApiMetricsMessage {
  type: MessageType
  subtype: 'api_metrics'
  [key: string]: any
}

export interface SystemLocalCommandMessage {
  type: MessageType
  subtype: 'local_command'
  [key: string]: any
}

export interface SystemCompactBoundaryMessage {
  type: MessageType
  subtype: 'compact_boundary'
  [key: string]: any
}

export interface SystemMicrocompactBoundaryMessage {
  type: MessageType
  subtype: 'microcompact_boundary'
  [key: string]: any
}

export interface SystemAPIErrorMessage {
  type: MessageType
  subtype: 'api_error'
  [key: string]: any
}

export interface SystemFileSnapshotMessage {
  type: MessageType
  subtype: 'file_snapshot'
  [key: string]: any
}

export interface SystemThinkingMessage {
  type: MessageType
  subtype: 'thinking'
  [key: string]: any
}

export interface AttachmentMessage<T = any> {
  type: MessageType
  [key: string]: any
}

export interface ProgressMessage<T = any> {
  type: MessageType
  [key: string]: any
}



export interface TombstoneMessage {
  type: MessageType
  [key: string]: any
}

export interface GroupedToolUseMessage {
  type: MessageType
  [key: string]: any
}

export interface CollapsedReadSearchGroup {
  type: MessageType
  [key: string]: any
}

export interface ToolUseSummaryMessage {
  type: MessageType
  [key: string]: any
}

export interface StreamEvent {
  type: MessageType
  [key: string]: any
}

export interface RequestStartEvent {
  type: MessageType
  [key: string]: any
}

export type CollapsibleMessage = any

export type RenderableMessage =
  | UserMessage
  | AssistantMessage
  | SystemMessage
  | AttachmentMessage
  | ProgressMessage
  | CollapsedReadSearchGroup
  | GroupedToolUseMessage

export interface NormalizedUserMessage<T = any> {
  type: MessageType
  [key: string]: any
}

export interface NormalizedAssistantMessage<T = any> {
  type: MessageType
  [key: string]: any
}

export interface Attachment {
  type: string
  [key: string]: any
}

export interface CompactMetadata {
  [key: string]: any
}

export interface StopHookInfo {
  [key: string]: any
}

// --- unions -----------------------------------------------------------------

export type SystemMessage =
  | SystemInformationalMessage
  | SystemPermissionRetryMessage
  | SystemBridgeStatusMessage
  | SystemScheduledTaskFireMessage
  | SystemStopHookSummaryMessage
  | SystemTurnDurationMessage
  | SystemAwaySummaryMessage
  | SystemMemorySavedMessage
  | SystemAgentsKilledMessage
  | SystemApiMetricsMessage
  | SystemLocalCommandMessage
  | SystemCompactBoundaryMessage
  | SystemMicrocompactBoundaryMessage
  | SystemAPIErrorMessage
  | SystemFileSnapshotMessage
  | SystemThinkingMessage

/**
 * The transcript message. Open on purpose: the code narrows it in places
 * where the upstream types allowed a comparison this snapshot's copy does
 * not (e.g. comparing an already-narrowed message against 'system').
 */
export interface Message {
  type: MessageType
  [key: string]: any
}

/**
 * What a hook reports back: either an attachment (the hook's verdict) or a
 * progress message (the hook still running).
 */
export type HookResultMessage = AttachmentMessage | ProgressMessage

export type NormalizedMessage = any
