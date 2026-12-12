/**
 * Message queue types (src/types/messageQueueTypes.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Queued command operation and its message form. */
export type QueueOperation = string
export type QueueOperationMessage = any
