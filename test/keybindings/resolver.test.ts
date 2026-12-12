/**
 * Keybinding resolution (src/keybindings/resolver.ts).
 */
import { describe, expect, test } from 'bun:test'

import { parseBindings } from 'src/keybindings/parser.js'
import { resolveKey, resolveKeyWithChordState } from 'src/keybindings/resolver.js'
import type { Key } from 'src/types/keys.js'

const key = (overrides: Partial<Key> = {}): Key => ({
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  wheelUp: false,
  wheelDown: false,
  home: false,
  end: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  fn: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  super: false,
  ...overrides,
})

const bindings = parseBindings([
  { context: 'Chat', bindings: { 'ctrl+k': 'app:clear', 'ctrl+s': 'app:save' } },
  { context: 'Global', bindings: { 'ctrl+q': 'app:quit' } },
])

describe('resolveKey', () => {
  test('matches a binding in an active context', () => {
    const result = resolveKey('k', key({ ctrl: true }), ['Chat'], bindings)
    expect(result).toEqual({ type: 'match', action: 'app:clear' })
  })

  test('ignores bindings in inactive contexts', () => {
    const result = resolveKey('q', key({ ctrl: true }), ['Chat'], bindings)
    expect(result).toEqual({ type: 'none' })
  })

  test('matches a Global binding from any context', () => {
    const result = resolveKey('q', key({ ctrl: true }), ['Chat', 'Global'], bindings)
    expect(result).toEqual({ type: 'match', action: 'app:quit' })
  })

  test('reports an unbound key', () => {
    const unbound = parseBindings([
      { context: 'Chat', bindings: { 'ctrl+k': null } },
    ])
    const result = resolveKey('k', key({ ctrl: true }), ['Chat'], unbound)
    expect(result).toEqual({ type: 'unbound' })
  })

  test('requires the modifiers to match', () => {
    const result = resolveKey('k', key(), ['Chat'], bindings)
    expect(result).toEqual({ type: 'none' })
  })

  test('the last matching binding wins', () => {
    const stacked = parseBindings([
      { context: 'Chat', bindings: { 'ctrl+k': 'app:first' } },
      { context: 'Chat', bindings: { 'ctrl+k': 'app:second' } },
    ])
    const result = resolveKey('k', key({ ctrl: true }), ['Chat'], stacked)
    expect(result).toEqual({ type: 'match', action: 'app:second' })
  })
})

describe('resolveKeyWithChordState', () => {
  const chordBindings = parseBindings([
    { context: 'Chat', bindings: { 'ctrl+k ctrl+s': 'app:chord' } },
  ])

  test('starts a chord when a longer binding could match', () => {
    const result = resolveKeyWithChordState(
      'k',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      null,
    )
    expect(result.type).toBe('chord_started')
  })

  test('completes a chord', () => {
    const started = resolveKeyWithChordState(
      'k',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      null,
    )
    if (started.type !== 'chord_started') throw new Error('expected a chord')
    const result = resolveKeyWithChordState(
      's',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      started.pending,
    )
    expect(result).toEqual({ type: 'match', action: 'app:chord' })
  })

  test('cancels a chord on escape', () => {
    const started = resolveKeyWithChordState(
      'k',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      null,
    )
    if (started.type !== 'chord_started') throw new Error('expected a chord')
    const result = resolveKeyWithChordState(
      '',
      key({ escape: true }),
      ['Chat'],
      chordBindings,
      started.pending,
    )
    expect(result).toEqual({ type: 'chord_cancelled' })
  })

  test('cancels a chord when the second key does not match', () => {
    const started = resolveKeyWithChordState(
      'k',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      null,
    )
    if (started.type !== 'chord_started') throw new Error('expected a chord')
    const result = resolveKeyWithChordState(
      'x',
      key({ ctrl: true }),
      ['Chat'],
      chordBindings,
      started.pending,
    )
    expect(result).toEqual({ type: 'chord_cancelled' })
  })

  test('a single-key binding still fires when no chord is pending', () => {
    const result = resolveKeyWithChordState(
      'k',
      key({ ctrl: true }),
      ['Chat'],
      bindings,
      null,
    )
    expect(result).toEqual({ type: 'match', action: 'app:clear' })
  })
})
