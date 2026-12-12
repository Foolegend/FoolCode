/**
 * Spinner types (src/components/Spinner/types.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** Spinner render modes and colors. */
export type SpinnerMode = string

export interface RGBColor {
  r: number
  g: number
  b: number
  [key: string]: any
}
