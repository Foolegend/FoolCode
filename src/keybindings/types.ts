/**
 * Keybinding types (src/keybindings/types.ts)
 *
 * Missing from the upstream snapshot. Over a hundred files import these
 * symbols for types only, so the module is reconstructed here from the
 * importers — permissive on purpose, exactly like `src/types/message.ts`.
 * Restoring the real upstream shapes is a drop-in replacement.
 *
 * Type-only: this module has no runtime cost.
 */
/** One parsed keystroke, e.g. `ctrl+shift+k`. */
export interface ParsedKeystroke {
  key: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  super: boolean
}

/** A sequence of keystrokes, e.g. `ctrl+k ctrl+s`. */
export type Chord = ParsedKeystroke[]

export type KeybindingContextName = string
export type KeybindingAction = string

export interface KeybindingBlock {
  context: KeybindingContextName
  bindings: Record<string, string | null>
}

export interface ParsedBinding {
  chord: Chord
  action: string | null
  context: KeybindingContextName
}
