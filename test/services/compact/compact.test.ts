/**
 * Compaction helpers (src/services/compact/compact.ts and grouping.ts).
 */
import { describe, expect, test } from 'bun:test'

import { groupMessagesByApiRound } from 'src/services/compact/grouping.js'
import {
  annotateBoundaryWithPreservedSegment,
  buildPostCompactMessages,
  mergeHookInstructions,
  stripImagesFromMessages,
  stripReinjectedAttachments,
  truncateHeadForPTLRetry,
} from 'src/services/compact/compact.js'
import type { Message } from 'src/types/message.js'

const user = (content: any, overrides: Record<string, unknown> = {}) =>
  ({
    type: 'user',
    message: { role: 'user', content },
    uuid: 'u',
    timestamp: '',
    ...overrides,
  }) as unknown as Message

const assistant = (id: string, content: any = []) =>
  ({
    type: 'assistant',
    message: { id, role: 'assistant', content },
    uuid: `a-${id}`,
    timestamp: '',
  }) as unknown as Message

describe('groupMessagesByApiRound', () => {
  test('the preamble and each API round become their own groups', () => {
    const groups = groupMessagesByApiRound([
      user('q1'),
      assistant('m1'),
      user('q2'),
      assistant('m2'),
    ])
    // group 0 is the preamble; a round starts at its assistant message
    expect(groups.map(g => g.length)).toEqual([1, 2, 1])
    expect(groups[0]?.[0]).toMatchObject({ type: 'user' })
    expect(groups[1]?.[0]).toMatchObject({ type: 'assistant' })
  })

  test('keeps chunks from the same response in one group', () => {
    const groups = groupMessagesByApiRound([
      user('q'),
      assistant('m1'),
      assistant('m1'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups[1]).toHaveLength(2)
  })

  test('keeps an interleaved tool result in the same round', () => {
    const groups = groupMessagesByApiRound([
      user('q'),
      assistant('m1'),
      user([{ type: 'tool_result', tool_use_id: 't1' }]),
      assistant('m1'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups[1]?.[1]).toMatchObject({ type: 'user' })
  })

  test('is empty for no messages', () => {
    expect(groupMessagesByApiRound([])).toEqual([])
  })
})

describe('stripImagesFromMessages', () => {
  test('replaces a top-level image with a text marker', () => {
    const [out] = stripImagesFromMessages([
      user([
        { type: 'text', text: 'look' },
        { type: 'image', source: {} },
      ]),
    ])
    expect(JSON.stringify(out)).toContain('[image]')
    expect(JSON.stringify(out)).not.toContain('"type":"image"')
  })

  test('replaces a document', () => {
    const [out] = stripImagesFromMessages([
      user([{ type: 'document', source: {} }]),
    ])
    expect(JSON.stringify(out)).toContain('[document]')
  })

  test('replaces media nested in a tool result', () => {
    const [out] = stripImagesFromMessages([
      user([
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [{ type: 'image', source: {} }],
        },
      ]),
    ])
    expect(JSON.stringify(out)).toContain('[image]')
    expect(JSON.stringify(out)).toContain('tool_result')
  })

  test('returns the same message when there is no media', () => {
    const original = user([{ type: 'text', text: 'hi' }])
    expect(stripImagesFromMessages([original])[0]).toBe(original)
  })

  test('leaves a string-content message alone', () => {
    const original = user('hi')
    expect(stripImagesFromMessages([original])[0]).toBe(original)
  })
})

describe('stripReinjectedAttachments', () => {
  test('is a no-op outside the experimental build', () => {
    const messages = [user('hi')]
    expect(stripReinjectedAttachments(messages)).toBe(messages)
  })
})

describe('buildPostCompactMessages', () => {
  test('orders boundary, summary, kept messages, attachments and hook results', () => {
    const boundary = { type: 'system', uuid: 'b' } as never
    const summary = [user('s')]
    const keep = [user('k')]
    const attachments = [{ type: 'attachment', attachment: {} }] as never[]
    const hookResults = [{ type: 'hook_result' }] as never[]

    const result = buildPostCompactMessages({
      boundaryMarker: boundary,
      summaryMessages: summary,
      messagesToKeep: keep,
      attachments,
      hookResults,
    } as never)

    expect(result[0]).toBe(boundary)
    expect(result[1]).toBe(summary[0])
    expect(result[2]).toBe(keep[0])
    expect(result[3]).toBe(attachments[0])
    expect(result[4]).toBe(hookResults[0])
  })
})

describe('annotateBoundaryWithPreservedSegment', () => {
  const boundary = {
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b',
    timestamp: '',
    compactMetadata: { trigger: 'auto' },
  } as never

  test('records the head and tail of the kept segment', () => {
    const kept = [user('a', { uuid: 'h' }), user('b', { uuid: 't' })]
    const annotated = annotateBoundaryWithPreservedSegment(
      boundary,
      'anchor' as never,
      kept,
    )
    expect(annotated.compactMetadata?.preservedSegment).toEqual({
      headUuid: 'h',
      anchorUuid: 'anchor',
      tailUuid: 't',
    })
  })

  test('is a no-op without kept messages', () => {
    expect(
      annotateBoundaryWithPreservedSegment(boundary, 'anchor' as never, []),
    ).toBe(boundary)
    expect(
      annotateBoundaryWithPreservedSegment(boundary, 'anchor' as never, undefined),
    ).toBe(boundary)
  })
})

describe('mergeHookInstructions', () => {
  test('appends the hook instructions', () => {
    expect(mergeHookInstructions('user', 'hook')).toBe('user\n\nhook')
  })

  test('falls back to whichever side is present', () => {
    expect(mergeHookInstructions('user', undefined)).toBe('user')
    expect(mergeHookInstructions(undefined, 'hook')).toBe('hook')
  })

  test('normalizes empty strings', () => {
    expect(mergeHookInstructions('', '')).toBeUndefined()
    expect(mergeHookInstructions(undefined, '')).toBeUndefined()
  })
})

describe('truncateHeadForPTLRetry', () => {
  test('bails out when there are fewer than two rounds', () => {
    const ptl = assistant('m1', [{ type: 'text', text: 'prompt is too long' }])
    expect(truncateHeadForPTLRetry([assistant('m1')], ptl)).toBeNull()
  })
})
