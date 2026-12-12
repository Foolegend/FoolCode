/**
 * LSP server types (src/services/lsp/types.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Configuration and runtime state of a language server. */
export type LspServerConfig = any
export type ScopedLspServerConfig = any
export type LspServerState = any
