/**
 * Context window helpers (src/utils/context.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  calculateContextPercentages,
  getContextWindowForModel,
  getModelMaxOutputTokens,
  has1mContext,
  is1mContextDisabled,
  modelSupports1M,
} from 'src/utils/context.js'

describe('has1mContext', () => {
  const saved = process.env.FOOL_CODE_DISABLE_1M_CONTEXT

  beforeEach(() => {
    delete process.env.FOOL_CODE_DISABLE_1M_CONTEXT
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.FOOL_CODE_DISABLE_1M_CONTEXT
    else process.env.FOOL_CODE_DISABLE_1M_CONTEXT = saved
  })

  test('detects the 1m suffix', () => {
    expect(has1mContext('claude-opus-4-6[1m]')).toBe(true)
    expect(has1mContext('claude-opus-4-6[1M]')).toBe(true)
  })

  test('a model without the suffix has no 1m context', () => {
    expect(has1mContext('claude-opus-4-6')).toBe(false)
  })

  test('can be turned off', () => {
    process.env.FOOL_CODE_DISABLE_1M_CONTEXT = '1'
    expect(is1mContextDisabled()).toBe(true)
    expect(has1mContext('claude-opus-4-6[1m]')).toBe(false)
    expect(modelSupports1M('claude-opus-4-6')).toBe(false)
  })
})

describe('modelSupports1M', () => {
  test('knows which models have a 1m window', () => {
    expect(modelSupports1M('claude-opus-4-6')).toBe(true)
    expect(modelSupports1M('claude-sonnet-4-6')).toBe(true)
    expect(modelSupports1M('claude-haiku-4-5')).toBe(false)
  })
})

describe('getContextWindowForModel', () => {
  test('a 1m model gets the big window', () => {
    expect(getContextWindowForModel('claude-opus-4-6[1m]')).toBe(1_000_000)
  })

  test('a normal model gets the standard window', () => {
    const window = getContextWindowForModel('claude-opus-4-6')
    expect(window).toBeGreaterThan(0)
    expect(window).toBeLessThan(1_000_000)
  })
})

describe('calculateContextPercentages', () => {
  test('is null without usage', () => {
    expect(calculateContextPercentages(null, 200_000)).toEqual({
      used: null,
      remaining: null,
    })
  })

  test('sums the input and cache tokens', () => {
    expect(
      calculateContextPercentages(
        {
          input_tokens: 10_000,
          cache_creation_input_tokens: 10_000,
          cache_read_input_tokens: 0,
        },
        100_000,
      ),
    ).toEqual({ used: 20, remaining: 80 })
  })

  test('clamps to 100 percent', () => {
    expect(
      calculateContextPercentages(
        {
          input_tokens: 200_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        100_000,
      ),
    ).toEqual({ used: 100, remaining: 0 })
  })
})

describe('getModelMaxOutputTokens', () => {
  test('gives the opus and sonnet limits', () => {
    const opus = getModelMaxOutputTokens('claude-opus-4-6')
    const sonnet = getModelMaxOutputTokens('claude-sonnet-4-6')
    expect(opus.default).toBeGreaterThan(0)
    expect(opus.upperLimit).toBeGreaterThanOrEqual(opus.default)
    expect(sonnet.upperLimit).toBeGreaterThanOrEqual(sonnet.default)
  })
})
