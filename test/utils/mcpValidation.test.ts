/**
 * MCP output size estimation (src/utils/mcpValidation.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  getContentSizeEstimate,
  getMaxMcpOutputTokens,
  IMAGE_TOKEN_ESTIMATE,
} from 'src/utils/mcpValidation.js'

describe('getContentSizeEstimate', () => {
  test('is zero without content', () => {
    expect(getContentSizeEstimate(undefined)).toBe(0)
    expect(getContentSizeEstimate('')).toBe(0)
  })

  test('estimates a string by its length', () => {
    expect(getContentSizeEstimate('a'.repeat(40))).toBe(10)
    expect(getContentSizeEstimate('a'.repeat(41))).toBe(10)
  })

  test('sums the text blocks', () => {
    expect(
      getContentSizeEstimate([
        { type: 'text', text: 'a'.repeat(40) },
        { type: 'text', text: 'b'.repeat(80) },
      ]),
    ).toBe(30)
  })

  test('counts an image as a fixed estimate', () => {
    expect(
      getContentSizeEstimate([
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: 'AAA' },
        },
      ]),
    ).toBe(IMAGE_TOKEN_ESTIMATE)
  })
})

describe('getMaxMcpOutputTokens', () => {
  const saved = process.env.MAX_MCP_OUTPUT_TOKENS

  beforeEach(() => {
    delete process.env.MAX_MCP_OUTPUT_TOKENS
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.MAX_MCP_OUTPUT_TOKENS
    else process.env.MAX_MCP_OUTPUT_TOKENS = saved
  })

  test('honors the env override', () => {
    process.env.MAX_MCP_OUTPUT_TOKENS = '1234'
    expect(getMaxMcpOutputTokens()).toBe(1234)
  })

  test('ignores an invalid env override', () => {
    process.env.MAX_MCP_OUTPUT_TOKENS = 'not-a-number'
    expect(getMaxMcpOutputTokens()).toBeGreaterThan(0)
  })
})
