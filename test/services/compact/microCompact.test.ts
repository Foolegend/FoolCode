/**
 * Micro-compaction helpers (src/services/compact/microCompact.ts).
 */
import { describe, expect, test } from 'bun:test'

import type { Message } from 'src/types/message.js'
import {
  estimateMessageTokens,
  evaluateTimeBasedTrigger,
} from 'src/services/compact/microCompact.js'

const user = (content: any) =>
  ({
    type: 'user',
    uuid: 'u',
    timestamp: 't',
    message: { role: 'user', content },
  }) as unknown as Message

const assistant = (content: any, timestamp = 't') =>
  ({
    type: 'assistant',
    uuid: 'a',
    timestamp,
    message: { id: 'm', role: 'assistant', content },
  }) as unknown as Message

describe('estimateMessageTokens', () => {
  test('is zero without messages', () => {
    expect(estimateMessageTokens([])).toBe(0)
  })

  test('estimates text as length/4, padded by 4/3', () => {
    // 'abcd' → 1 token → ceil(4/3) = 2
    expect(estimateMessageTokens([user([{ type: 'text', text: 'abcd' }])])).toBe(2)
    // 'abcdefgh' → 2 tokens → ceil(8/3) = 3
    expect(estimateMessageTokens([user([{ type: 'text', text: 'abcdefgh' }])])).toBe(
      3,
    )
  })

  test('counts an image as a fixed 2000 tokens', () => {
    // 2000 * 4/3 → ceil = 2667
    expect(estimateMessageTokens([user([{ type: 'image', source: {} }])])).toBe(
      2667,
    )
  })

  test('counts tool_use name and input', () => {
    const tokens = estimateMessageTokens([
      assistant([{ type: 'tool_use', id: 't', name: 'Bash', input: {} }]),
    ])
    expect(tokens).toBeGreaterThan(0)
  })

  test('counts the thinking text but not the signature', () => {
    const withThinking = estimateMessageTokens([
      assistant([{ type: 'thinking', thinking: 'abcdefgh', signature: 'x'.repeat(400) }]),
    ])
    // Only the 8-char thinking text is counted → 2 tokens → ceil(8/3) = 3
    expect(withThinking).toBe(3)
  })

  test('counts tool_result string content', () => {
    expect(
      estimateMessageTokens([
        user([{ type: 'tool_result', tool_use_id: 't', content: 'abcdefgh' }]),
      ]),
    ).toBe(3)
  })

  test('sums blocks across messages', () => {
    // 1 (text) + 2000 (image) = 2001 → ceil(2668) = 2668
    expect(
      estimateMessageTokens([
        user([
          { type: 'text', text: 'abcd' },
          { type: 'image', source: {} },
        ]),
      ]),
    ).toBe(2668)
  })

  test('ignores non user/assistant messages', () => {
    expect(
      estimateMessageTokens([
        { type: 'system', uuid: 's', timestamp: 't' } as Message,
        { type: 'progress', uuid: 'p', timestamp: 't' } as Message,
      ]),
    ).toBe(0)
  })

  test('ignores string content', () => {
    expect(estimateMessageTokens([user('abcd')])).toBe(0)
  })
})

describe('evaluateTimeBasedTrigger', () => {
  test('is disabled by default', () => {
    expect(
      evaluateTimeBasedTrigger(
        [assistant([{ type: 'text', text: 'hi' }])],
        'repl_main_thread',
      ),
    ).toBeNull()
  })

  test('is a no-op without a query source', () => {
    expect(evaluateTimeBasedTrigger([], undefined)).toBeNull()
  })
})
