/**
 * Secure storage types (src/utils/secureStorage/types.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Storage backend abstraction for credentials and tokens. */
export type SecureStorage = any

export type SecureStorageData = any
