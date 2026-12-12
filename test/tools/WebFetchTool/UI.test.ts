/**
 * WebFetch tool display helpers (src/tools/WebFetchTool/UI.ts).
 */
import { describe, expect, test } from 'bun:test'

import { TOOL_SUMMARY_MAX_LENGTH } from 'src/constants/toolLimits.js'
import { getToolUseSummary } from 'src/tools/WebFetchTool/UI.js'

describe('getToolUseSummary', () => {
  test('is null without a url', () => {
    expect(getToolUseSummary(undefined)).toBeNull()
    expect(getToolUseSummary({})).toBeNull()
  })

  test('shows the url', () => {
    expect(getToolUseSummary({ url: 'https://example.test' })).toBe(
      'https://example.test',
    )
  })

  test('truncates a long url', () => {
    const url = `https://example.test/${'a'.repeat(TOOL_SUMMARY_MAX_LENGTH + 10)}`
    const summary = getToolUseSummary({ url })
    expect(summary!.length).toBeLessThanOrEqual(TOOL_SUMMARY_MAX_LENGTH)
  })
})
