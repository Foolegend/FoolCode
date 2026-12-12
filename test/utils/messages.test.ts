/**
 * Message helpers (src/utils/messages.ts).
 *
 * Only the pure helpers are covered — the constructors that touch the API
 * client or settings are exercised by the extension end-to-end suite.
 */
import { describe, expect, test } from 'bun:test'

import { NO_CONTENT_MESSAGE } from 'src/constants/messages.js'
import type { Message } from 'src/types/message.js'
import {
  AUTO_REJECT_MESSAGE,
  buildClassifierUnavailableMessage,
  buildYoloRejectionMessage,
  createModelSwitchBreadcrumbs,
  createToolResultStopMessage,
  deriveShortMessageId,
  deriveUUID,
  extractTag,
  formatCommandInputTags,
  getLastAssistantMessage,
  hasToolCallsInLastAssistantTurn,
  isClassifierDenial,
  isNotEmptyMessage,
  isSyntheticMessage,
  isToolUseRequestMessage,
  isToolUseResultMessage,
  prepareUserContent,
} from 'src/utils/messages.js'

const user = (content: any, overrides: Record<string, unknown> = {}) =>
  ({
    type: 'user',
    message: { role: 'user', content },
    uuid: '00000000-0000-0000-0000-000000000001',
    timestamp: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }) as unknown as Message

const assistant = (content: any, overrides: Record<string, unknown> = {}) =>
  ({
    type: 'assistant',
    message: { role: 'assistant', content },
    uuid: '00000000-0000-0000-0000-000000000002',
    timestamp: '2024-01-01T00:00:00.000Z',
    ...overrides,
  }) as unknown as Message

describe('deriveShortMessageId', () => {
  test('is deterministic and six characters long', () => {
    const id = deriveShortMessageId('12345678-90ab-cdef-1234-567890abcdef')
    expect(id).toHaveLength(6)
    expect(deriveShortMessageId('12345678-90ab-cdef-1234-567890abcdef')).toBe(id)
  })

  test('depends on the leading hex digits', () => {
    expect(deriveShortMessageId('aaaaaaaa-0000-0000-0000-000000000000')).not.toBe(
      deriveShortMessageId('bbbbbbbb-0000-0000-0000-000000000000'),
    )
  })
})

describe('deriveUUID', () => {
  test('keeps the parent prefix and encodes the index', () => {
    const parent = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    expect(deriveUUID(parent as never, 1)).toBe(
      'aaaaaaaa-aaaa-aaaa-aaaa-000000000001',
    )
    expect(deriveUUID(parent as never, 16)).toBe(
      'aaaaaaaa-aaaa-aaaa-aaaa-000000000010',
    )
  })

  test('is deterministic', () => {
    const parent = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    expect(deriveUUID(parent as never, 3)).toBe(deriveUUID(parent as never, 3))
  })
})

describe('extractTag', () => {
  test('extracts the content', () => {
    expect(extractTag('<a>hello</a>', 'a')).toBe('hello')
  })

  test('handles attributes', () => {
    expect(extractTag('<a href="x">hi</a>', 'a')).toBe('hi')
  })

  test('is case-insensitive', () => {
    expect(extractTag('<A>hi</A>', 'a')).toBe('hi')
  })

  test('matches non-greedily for nested tags of the same name', () => {
    // The first closing tag wins; the inner opening tag stays in the content.
    expect(extractTag('<a>outer<a>inner</a></a>', 'a')).toBe('outer<a>inner')
  })

  test('returns null for a missing tag or empty input', () => {
    expect(extractTag('<b>x</b>', 'a')).toBeNull()
    expect(extractTag('', 'a')).toBeNull()
    expect(extractTag('<a>x</a>', '')).toBeNull()
  })
})

describe('isNotEmptyMessage', () => {
  test('accepts a non-empty string', () => {
    expect(isNotEmptyMessage(user('hello'))).toBe(true)
  })

  test('rejects empty and whitespace-only strings', () => {
    expect(isNotEmptyMessage(user(''))).toBe(false)
    expect(isNotEmptyMessage(user('   '))).toBe(false)
  })

  test('rejects an empty block array', () => {
    expect(isNotEmptyMessage(user([]))).toBe(false)
  })

  test('rejects the empty-content placeholder and the interrupt message', () => {
    expect(isNotEmptyMessage(user([{ type: 'text', text: NO_CONTENT_MESSAGE }]))).toBe(
      false,
    )
    expect(
      isNotEmptyMessage(
        user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]),
      ),
    ).toBe(false)
  })

  test('accepts a single text block with content', () => {
    expect(isNotEmptyMessage(user([{ type: 'text', text: 'hi' }]))).toBe(true)
  })

  test('accepts non-text blocks', () => {
    expect(isNotEmptyMessage(user([{ type: 'image' }]))).toBe(true)
  })

  test('always accepts system, attachment and progress messages', () => {
    expect(isNotEmptyMessage({ type: 'system' } as never)).toBe(true)
    expect(isNotEmptyMessage({ type: 'attachment' } as never)).toBe(true)
    expect(isNotEmptyMessage({ type: 'progress' } as never)).toBe(true)
  })
})

describe('getLastAssistantMessage', () => {
  test('finds the last assistant message', () => {
    const messages = [
      user('a'),
      assistant('b'),
      user('c'),
      assistant('d'),
    ]
    expect(getLastAssistantMessage(messages)?.uuid).toBe(
      '00000000-0000-0000-0000-000000000002',
    )
  })

  test('is undefined without an assistant message', () => {
    expect(getLastAssistantMessage([user('a')])).toBeUndefined()
  })
})

describe('hasToolCallsInLastAssistantTurn', () => {
  test('detects a tool_use block', () => {
    expect(
      hasToolCallsInLastAssistantTurn([
        assistant([{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }]),
      ]),
    ).toBe(true)
  })

  test('is false for text-only content', () => {
    expect(
      hasToolCallsInLastAssistantTurn([assistant([{ type: 'text', text: 'hi' }])]),
    ).toBe(false)
  })
})

describe('isSyntheticMessage', () => {
  test('matches the known synthetic texts', () => {
    expect(
      isSyntheticMessage(user([{ type: 'text', text: '[Request interrupted by user]' }])),
    ).toBe(true)
  })

  test('does not match ordinary content', () => {
    expect(isSyntheticMessage(user([{ type: 'text', text: 'hello' }]))).toBe(false)
  })

  test('ignores non user/assistant messages', () => {
    expect(
      isSyntheticMessage({ type: 'progress', message: { content: [] } } as never),
    ).toBe(false)
  })
})

describe('isToolUseRequestMessage / isToolUseResultMessage', () => {
  test('detects a tool use request', () => {
    expect(
      isToolUseRequestMessage([
        assistant([{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }]),
      ][0] as Message),
    ).toBe(true)
    expect(
      isToolUseRequestMessage(assistant([{ type: 'text', text: 'hi' }])),
    ).toBe(false)
  })

  test('detects a tool result', () => {
    expect(
      isToolUseResultMessage(user([{ type: 'tool_result', tool_use_id: 'x' }])),
    ).toBe(true)
  })

  test('detects a structured tool result', () => {
    expect(isToolUseResultMessage(user('hi', { toolUseResult: {} }))).toBe(true)
  })

  test('is false for a plain user message', () => {
    expect(isToolUseResultMessage(user('hi'))).toBe(false)
  })
})

describe('prepareUserContent', () => {
  test('returns the plain string when there are no preceding blocks', () => {
    expect(
      prepareUserContent({ inputString: 'hi', precedingInputBlocks: [] }),
    ).toBe('hi')
  })

  test('appends the input as a text block', () => {
    expect(
      prepareUserContent({
        inputString: 'hi',
        precedingInputBlocks: [{ type: 'text', text: 'before' }],
      }),
    ).toEqual([
      { type: 'text', text: 'before' },
      { type: 'text', text: 'hi' },
    ])
  })
})

describe('formatting helpers', () => {
  test('formatCommandInputTags wraps the name and args in tags', () => {
    const text = formatCommandInputTags('model', 'opus')
    expect(text).toContain('/model')
    expect(text).toContain('opus')
  })

  test('createToolResultStopMessage builds an error result', () => {
    const block = createToolResultStopMessage('tool-1')
    expect(block.type).toBe('tool_result')
    expect(block.tool_use_id).toBe('tool-1')
    expect(block.is_error).toBe(true)
  })

  test('createModelSwitchBreadcrumbs returns caveat, command and stdout', () => {
    const messages = createModelSwitchBreadcrumbs('opus', 'Opus 4.6')
    expect(messages).toHaveLength(3)
    expect(messages[0]?.isMeta).toBe(true)
    expect(JSON.stringify(messages[2])).toContain('Set model to Opus 4.6')
  })
})

describe('rejection messages', () => {
  test('AUTO_REJECT_MESSAGE names the tool and carries the guidance', () => {
    const text = AUTO_REJECT_MESSAGE('Bash')
    expect(text).toContain('Bash')
    expect(text).toContain('work around this denial')
  })

  test('classifier denials are detectable', () => {
    const text = buildYoloRejectionMessage('unsafe command')
    expect(isClassifierDenial(text)).toBe(true)
    expect(isClassifierDenial('nope')).toBe(false)
    expect(text).toContain('unsafe command')
  })

  test('the unavailable message names the model and tool', () => {
    const text = buildClassifierUnavailableMessage('Bash', 'claude-haiku-4-5')
    expect(text).toContain('claude-haiku-4-5')
    expect(text).toContain('Bash')
  })
})
