/**
 * Auto-compact thresholds (src/services/compact/autoCompact.ts).
 *
 * The context window is pinned through FOOL_CODE_AUTO_COMPACT_WINDOW and
 * auto-compact is turned off through DISABLE_AUTO_COMPACT so the numbers
 * below do not depend on the machine's settings.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  AUTOCOMPACT_BUFFER_TOKENS,
  calculateTokenWarningState,
  getAutoCompactThreshold,
  getEffectiveContextWindowSize,
  isAutoCompactEnabled,
} from 'src/services/compact/autoCompact.js'

const MODEL = 'claude-opus-4-6'

describe('auto-compact thresholds', () => {
  const saved = {
    window: process.env.FOOL_CODE_AUTO_COMPACT_WINDOW,
    disable: process.env.DISABLE_AUTO_COMPACT,
    pct: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE,
  }

  beforeEach(() => {
    process.env.FOOL_CODE_AUTO_COMPACT_WINDOW = '100000'
    process.env.DISABLE_AUTO_COMPACT = '1'
    delete process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE
  })

  afterEach(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    restore('FOOL_CODE_AUTO_COMPACT_WINDOW', saved.window)
    restore('DISABLE_AUTO_COMPACT', saved.disable)
    restore('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', saved.pct)
  })

  test('the effective window is capped by the env var', () => {
    expect(getEffectiveContextWindowSize(MODEL)).toBeLessThanOrEqual(100000)
  })

  test('the threshold leaves room for the summary', () => {
    expect(getAutoCompactThreshold(MODEL)).toBe(
      getEffectiveContextWindowSize(MODEL) - AUTOCOMPACT_BUFFER_TOKENS,
    )
  })

  test('the percentage override lowers the threshold', () => {
    const normal = getAutoCompactThreshold(MODEL)
    process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '50'
    expect(getAutoCompactThreshold(MODEL)).toBeLessThan(normal)
  })

  test('an out-of-range percentage override is ignored', () => {
    const normal = getAutoCompactThreshold(MODEL)
    process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '500'
    expect(getAutoCompactThreshold(MODEL)).toBe(normal)
  })

  test('auto-compact can be turned off', () => {
    expect(isAutoCompactEnabled()).toBe(false)
  })

  test('an empty context reports full headroom', () => {
    const state = calculateTokenWarningState(0, MODEL)
    expect(state.percentLeft).toBe(100)
    expect(state.isAboveWarningThreshold).toBe(false)
    expect(state.isAboveErrorThreshold).toBe(false)
  })

  test('the warning threshold comes before the error threshold', () => {
    const state = calculateTokenWarningState(1_000_000, MODEL)
    expect(state.percentLeft).toBe(0)
    expect(state.isAboveWarningThreshold).toBe(true)
    expect(state.isAboveErrorThreshold).toBe(true)
  })
})
