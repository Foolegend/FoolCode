/**
 * Rate limit messages (src/services/rateLimitMessages.ts).
 */
import { describe, expect, test } from 'bun:test'

import type { ClaudeAILimits } from 'src/services/claudeAiLimits.js'
import {
  getRateLimitErrorMessage,
  getRateLimitMessage,
  getRateLimitWarning,
  isRateLimitErrorMessage,
  RATE_LIMIT_ERROR_PREFIXES,
} from 'src/services/rateLimitMessages.js'

const limits = (overrides: Partial<ClaudeAILimits> = {}): ClaudeAILimits => ({
  status: 'allowed',
  unifiedRateLimitFallbackAvailable: false,
  isUsingOverage: false,
  ...overrides,
})

describe('isRateLimitErrorMessage', () => {
  test('matches the known prefixes', () => {
    for (const prefix of RATE_LIMIT_ERROR_PREFIXES) {
      expect(isRateLimitErrorMessage(`${prefix} something`)).toBe(true)
    }
  })

  test('does not match an unrelated message', () => {
    expect(isRateLimitErrorMessage('Something else went wrong')).toBe(false)
  })
})

describe('getRateLimitMessage', () => {
  test('is null when everything is fine', () => {
    expect(getRateLimitMessage(limits(), 'claude-opus-4-6')).toBeNull()
  })

  test('reports a rejection as an error', () => {
    const message = getRateLimitMessage(
      limits({ status: 'rejected' }),
      'claude-opus-4-6',
    )
    expect(message?.severity).toBe('error')
    expect(message?.message.length).toBeGreaterThan(0)
  })

  test('warns when close to the overage limit', () => {
    const message = getRateLimitMessage(
      limits({ isUsingOverage: true, overageStatus: 'allowed_warning' }),
      'claude-opus-4-6',
    )
    expect(message?.severity).toBe('warning')
  })

  test('is null while overage is used without a warning', () => {
    expect(
      getRateLimitMessage(
        limits({ isUsingOverage: true, overageStatus: 'allowed' }),
        'claude-opus-4-6',
      ),
    ).toBeNull()
  })

  test('does not warn on a low utilization', () => {
    expect(
      getRateLimitMessage(
        limits({ status: 'allowed_warning', utilization: 0.2 }),
        'claude-opus-4-6',
      ),
    ).toBeNull()
  })
})

describe('getRateLimitErrorMessage / getRateLimitWarning', () => {
  test('the error message only returns errors', () => {
    expect(
      getRateLimitErrorMessage(limits({ status: 'rejected' }), 'claude-opus-4-6'),
    ).toContain('limit')
    expect(
      getRateLimitErrorMessage(
        limits({ isUsingOverage: true, overageStatus: 'allowed_warning' }),
        'claude-opus-4-6',
      ),
    ).toBeNull()
  })

  test('the warning only returns warnings', () => {
    expect(
      getRateLimitWarning(
        limits({ isUsingOverage: true, overageStatus: 'allowed_warning' }),
        'claude-opus-4-6',
      ),
    ).toContain('extra usage')
    expect(
      getRateLimitWarning(limits({ status: 'rejected' }), 'claude-opus-4-6'),
    ).toBeNull()
  })
})
