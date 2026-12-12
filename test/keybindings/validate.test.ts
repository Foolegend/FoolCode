/**
 * Keybinding config validation (src/keybindings/validate.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  checkDuplicateKeysInJson,
  checkDuplicates,
  formatWarning,
  formatWarnings,
  validateBindings,
  validateUserConfig,
} from 'src/keybindings/validate.js'

describe('validateUserConfig', () => {
  test('requires an array', () => {
    const warnings = validateUserConfig({ context: 'Chat' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.type).toBe('parse_error')
  })

  test('accepts a valid block', () => {
    const warnings = validateUserConfig([
      { context: 'Chat', bindings: { 'ctrl+k': 'app:clear' } },
    ])
    expect(warnings).toEqual([])
  })

  test('rejects an unknown context', () => {
    const warnings = validateUserConfig([
      { context: 'Nope', bindings: { 'ctrl+k': 'app:clear' } },
    ])
    expect(warnings[0]?.type).toBe('invalid_context')
  })

  test('rejects a missing bindings field', () => {
    const warnings = validateUserConfig([{ context: 'Chat' }])
    expect(warnings[0]?.message).toContain('missing "bindings" field')
  })

  test('rejects a non-string action', () => {
    const warnings = validateUserConfig([
      { context: 'Chat', bindings: { 'ctrl+k': 42 } },
    ])
    expect(warnings[0]?.type).toBe('invalid_action')
  })

  test('rejects a malformed keystroke', () => {
    const warnings = validateUserConfig([
      { context: 'Chat', bindings: { 'ctrl+': 'app:clear' } },
    ])
    expect(warnings[0]?.type).toBe('parse_error')
  })

  test('warns about a command binding outside the Chat context', () => {
    const warnings = validateUserConfig([
      { context: 'Global', bindings: { 'ctrl+k': 'command:mycmd' } },
    ])
    expect(warnings.some(w => w.message.includes('must be in "Chat" context'))).toBe(
      true,
    )
  })

  test('warns about a command binding with an invalid name', () => {
    const warnings = validateUserConfig([
      { context: 'Chat', bindings: { 'ctrl+k': 'command:my cmd!' } },
    ])
    expect(warnings.some(w => w.message.includes('command name may only'))).toBe(
      true,
    )
  })

  test('warns when pushToTalk is bound to a bare letter', () => {
    const warnings = validateUserConfig([
      { context: 'Chat', bindings: { 'v': 'voice:pushToTalk' } },
    ])
    expect(warnings.some(w => w.message.includes('prints into the input'))).toBe(
      true,
    )
  })
})

describe('checkDuplicates', () => {
  test('warns about a duplicate key in the same context', () => {
    const warnings = checkDuplicates([
      { context: 'Chat', bindings: { 'ctrl+k': 'app:first' } },
      { context: 'Chat', bindings: { 'ctrl+k': 'app:second' } },
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.type).toBe('duplicate')
  })

  test('allows the same key in different contexts', () => {
    const warnings = checkDuplicates([
      { context: 'Chat', bindings: { 'ctrl+k': 'app:first' } },
      { context: 'Global', bindings: { 'ctrl+k': 'app:second' } },
    ])
    expect(warnings).toEqual([])
  })
})

describe('checkDuplicateKeysInJson', () => {
  test('finds a duplicate key inside a bindings block', () => {
    const json = `{"context": "Chat", "bindings": {"ctrl+k": "app:a", "ctrl+k": "app:b"}}`
    const warnings = checkDuplicateKeysInJson(json)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.type).toBe('duplicate')
    expect(warnings[0]?.context).toBe('Chat')
  })

  test('does not report duplicates across blocks', () => {
    const json = `[{"context": "Chat", "bindings": {"ctrl+k": "app:a"}}, {"context": "Global", "bindings": {"ctrl+k": "app:b"}}]`
    expect(checkDuplicateKeysInJson(json)).toEqual([])
  })
})

describe('validateBindings', () => {
  test('combines the checks', () => {
    const warnings = validateBindings(
      [
        { context: 'Chat', bindings: { 'ctrl+k': 'app:first' } },
        { context: 'Chat', bindings: { 'ctrl+k': 'app:second' } },
      ],
      [],
    )
    expect(warnings.some(w => w.type === 'duplicate')).toBe(true)
  })
})

describe('formatting', () => {
  test('formats a single warning', () => {
    const text = formatWarning({
      type: 'parse_error',
      severity: 'error',
      message: 'boom',
    })
    expect(text).toContain('boom')
    expect(text).toContain('error')
  })

  test('formats a list of warnings', () => {
    const text = formatWarnings([
      { type: 'parse_error', severity: 'error', message: 'boom' },
      { type: 'duplicate', severity: 'warning', message: 'dup' },
    ])
    expect(text).toContain('1 keybinding error')
    expect(text).toContain('1 keybinding warning')
  })

  test('an empty list formats to an empty string', () => {
    expect(formatWarnings([])).toBe('')
  })
})
