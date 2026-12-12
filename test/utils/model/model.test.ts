/**
 * Model name canonicalization (src/utils/model/model.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  firstPartyNameToCanonical,
  normalizeModelStringForAPI,
} from 'src/utils/model/model.js'

describe('firstPartyNameToCanonical', () => {
  test('strips the date suffix', () => {
    expect(firstPartyNameToCanonical('claude-opus-4-6-20260101' as never)).toBe(
      'claude-opus-4-6',
    )
    expect(firstPartyNameToCanonical('claude-3-7-sonnet-20250219' as never)).toBe(
      'claude-3-7-sonnet',
    )
  })

  test('keeps the version', () => {
    expect(firstPartyNameToCanonical('claude-opus-4-5' as never)).toBe(
      'claude-opus-4-5',
    )
    expect(firstPartyNameToCanonical('claude-sonnet-4-6' as never)).toBe(
      'claude-sonnet-4-6',
    )
    expect(firstPartyNameToCanonical('claude-haiku-4-5' as never)).toBe(
      'claude-haiku-4-5',
    )
  })

  test('prefers the more specific version', () => {
    expect(firstPartyNameToCanonical('claude-opus-4-6-20260101' as never)).not.toBe(
      'claude-opus-4',
    )
  })

  test('is case-insensitive', () => {
    expect(firstPartyNameToCanonical('CLAUDE-OPUS-4-6' as never)).toBe(
      'claude-opus-4-6',
    )
  })

  test('handles the 3.x naming scheme', () => {
    expect(firstPartyNameToCanonical('claude-3-5-sonnet-20241022' as never)).toBe(
      'claude-3-5-sonnet',
    )
    expect(firstPartyNameToCanonical('claude-3-5-haiku-20241022' as never)).toBe(
      'claude-3-5-haiku',
    )
  })
})

describe('normalizeModelStringForAPI', () => {
  test('strips the 1m context suffix', () => {
    expect(normalizeModelStringForAPI('claude-opus-4-6[1m]')).toBe(
      'claude-opus-4-6',
    )
    expect(normalizeModelStringForAPI('claude-opus-4-6[1M]')).toBe(
      'claude-opus-4-6',
    )
    expect(normalizeModelStringForAPI('claude-opus-4-6[2m]')).toBe(
      'claude-opus-4-6',
    )
  })

  test('leaves a plain model name alone', () => {
    expect(normalizeModelStringForAPI('claude-opus-4-6')).toBe('claude-opus-4-6')
  })
})
