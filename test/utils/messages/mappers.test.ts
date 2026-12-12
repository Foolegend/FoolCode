/**
 * SDK message mapping (src/utils/messages/mappers.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  fromSDKCompactMetadata,
  localCommandOutputToSDKAssistantMessage,
  toInternalMessages,
  toSDKCompactMetadata,
  toSDKRateLimitInfo,
  toSDKMessages,
} from 'src/utils/messages/mappers.js'
import type { Message } from 'src/types/message.js'

const assistant = (overrides: Record<string, unknown> = {}) =>
  ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
    uuid: 'uuid-1',
    timestamp: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }) as unknown as Message

const user = (overrides: Record<string, unknown> = {}) =>
  ({
    type: 'user',
    message: { role: 'user', content: 'hello' },
    uuid: 'uuid-2',
    timestamp: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }) as unknown as Message

describe('toSDKCompactMetadata / fromSDKCompactMetadata', () => {
  test('maps the trigger and the token count', () => {
    const sdk = toSDKCompactMetadata({ trigger: 'auto', preTokens: 120 })
    expect(sdk).toEqual({ trigger: 'auto', pre_tokens: 120 })
  })

  test('maps the preserved segment', () => {
    const sdk = toSDKCompactMetadata({
      trigger: 'auto',
      preservedSegment: {
        headUuid: 'h',
        anchorUuid: 'a',
        tailUuid: 't',
      },
    })
    expect(sdk.preserved_segment).toEqual({
      head_uuid: 'h',
      anchor_uuid: 'a',
      tail_uuid: 't',
    })
  })

  test('omits the preserved segment when there is none', () => {
    const sdk = toSDKCompactMetadata({ trigger: 'auto' })
    expect(sdk.preserved_segment).toBeUndefined()
  })

  test('round-trips', () => {
    const meta = {
      trigger: 'manual',
      preTokens: 42,
      preservedSegment: { headUuid: 'h', anchorUuid: 'a', tailUuid: 't' },
    }
    expect(fromSDKCompactMetadata(toSDKCompactMetadata(meta))).toEqual(meta)
  })
})

describe('toInternalMessages', () => {
  test('converts an assistant message', () => {
    const [message] = toInternalMessages([
      { type: 'assistant', message: { role: 'assistant', content: [] }, uuid: 'u1' },
    ] as never)
    expect(message?.type).toBe('assistant')
    expect(message?.uuid).toBe('u1')
  })

  test('converts a user message and marks synthetic ones', () => {
    const [message] = toInternalMessages([
      {
        type: 'user',
        message: { role: 'user', content: 'hi' },
        uuid: 'u2',
        isSynthetic: true,
      },
    ] as never)
    expect(message?.type).toBe('user')
    expect(message?.isMeta).toBe(true)
  })

  test('drops the messages it does not understand', () => {
    expect(toInternalMessages([{ type: 'progress' }] as never)).toEqual([])
  })
})

describe('toSDKMessages', () => {
  test('converts an assistant message', () => {
    const [message] = toSDKMessages([assistant()])
    expect(message?.type).toBe('assistant')
    expect(message?.uuid).toBe('uuid-1')
  })

  test('converts a user message', () => {
    const [message] = toSDKMessages([user()])
    expect(message?.type).toBe('user')
    expect(message?.isSynthetic).toBeFalsy()
  })

  test('marks a meta user message as synthetic', () => {
    const [message] = toSDKMessages([user({ isMeta: true })])
    expect(message?.isSynthetic).toBe(true)
  })

  test('carries the tool use result', () => {
    const [message] = toSDKMessages([
      user({ toolUseResult: { ok: true } }),
    ])
    expect((message as { tool_use_result?: unknown }).tool_use_result).toEqual({
      ok: true,
    })
  })

  test('converts a compact boundary', () => {
    const [message] = toSDKMessages([
      {
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'uuid-3',
        compactMetadata: { trigger: 'auto', preTokens: 10 },
      } as unknown as Message,
    ])
    expect(message?.type).toBe('system')
    expect((message as { subtype?: string }).subtype).toBe('compact_boundary')
  })

  test('drops a system message without a known subtype', () => {
    expect(
      toSDKMessages([
        { type: 'system', subtype: 'informational', content: 'x' } as unknown as Message,
      ]),
    ).toEqual([])
  })

  test('converts a local command that carries output', () => {
    const [message] = toSDKMessages([
      {
        type: 'system',
        subtype: 'local_command',
        uuid: 'uuid-4',
        content: '<local-command-stdout>done</local-command-stdout>',
      } as unknown as Message,
    ])
    expect(message?.type).toBe('assistant')
  })

  test('drops a local command that only carries input metadata', () => {
    expect(
      toSDKMessages([
        {
          type: 'system',
          subtype: 'local_command',
          uuid: 'uuid-5',
          content: '<command-name>/cost</command-name>',
        } as unknown as Message,
      ]),
    ).toEqual([])
  })
})

describe('localCommandOutputToSDKAssistantMessage', () => {
  test('unwraps the stdout tag', () => {
    const message = localCommandOutputToSDKAssistantMessage(
      '<local-command-stdout>hello</local-command-stdout>',
      'uuid-6' as never,
    )
    expect(message.type).toBe('assistant')
    expect(message.uuid).toBe('uuid-6')
    const content = message.message.content as { type: string; text?: string }[]
    expect(content[0]?.text).toContain('hello')
  })

  test('strips ANSI codes', () => {
    const message = localCommandOutputToSDKAssistantMessage(
      '[31mred[0m',
      'uuid-7' as never,
    )
    const content = message.message.content as { type: string; text?: string }[]
    expect(content[0]?.text).not.toContain('[')
  })
})

describe('toSDKRateLimitInfo', () => {
  test('is undefined without limits', () => {
    expect(toSDKRateLimitInfo(undefined)).toBeUndefined()
  })

  test('drops the internal-only fields', () => {
    const info = toSDKRateLimitInfo({
      status: 'allowed',
      unifiedRateLimitFallbackAvailable: true,
    })
    expect(info?.status).toBe('allowed')
    expect(
      (info as { unifiedRateLimitFallbackAvailable?: unknown })
        .unifiedRateLimitFallbackAvailable,
    ).toBeUndefined()
  })

  test('keeps the optional fields that are set', () => {
    const info = toSDKRateLimitInfo({
      status: 'allowed',
      unifiedRateLimitFallbackAvailable: false,
      resetsAt: 123,
      utilization: 0.5,
    })
    expect(info?.resetsAt).toBe(123)
    expect(info?.utilization).toBe(0.5)
  })
})
