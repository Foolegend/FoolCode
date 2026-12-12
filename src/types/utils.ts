/**
 * Shared utility types (src/types/utils.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/**
 * Recursively marks a value as read-only.
 *
 * The upstream definition is unknown; this identity alias keeps the call
 * sites type-checking without inventing a mapped type.
 */
export type DeepImmutable<T> = T

/** All orderings of a set of values (kept permissive). */
export type Permutations<T> = T[]
