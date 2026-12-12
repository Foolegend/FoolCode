/**
 * Can-use-tool callback type (src/hooks/useCanUseTool.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Permission callback passed to tools: decide whether a tool call may run. */
export type CanUseToolFn = (...args: any[]) => Promise<any>
