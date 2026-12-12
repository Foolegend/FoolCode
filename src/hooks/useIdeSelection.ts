/**
 * IDE selection hook types (src/hooks/useIdeSelection.ts)
 *
 * Missing from the upstream snapshot; reconstructed from the importers as a
 * permissive type-only placeholder (see `src/types/message.ts` for the same
 * rationale). Type-only: no runtime cost.
 */
/** Selection reported by the IDE bridge. */
export interface IDESelection {
  filePath?: string
  text?: string
  [key: string]: any
}
