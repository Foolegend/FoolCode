/**
 * Tool progress payloads (src/types/tools.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Base payload for a tool progress message. */
export type ToolProgressData = any

export type AgentToolProgress = any
export type BashProgress = any
export type MCPProgress = any
export type PowerShellProgress = any
export type REPLToolProgress = any
export type SdkWorkflowProgress = any
export type ShellProgress = any
export type SkillToolProgress = any
export type TaskOutputProgress = any
export type WebSearchProgress = any
