/**
 * Message normalization (src/utils/messages.ts).
 *
 * `normalizeMessages` splits every message into one content block per entry
 * and re-derives uuids once a multi-block message appears — the renderer and
 * the API callers both rely on that shape.
 */
import { describe, expect, test } from 'bun:test'

import type { Message } from 'src/types/message.js'
import {
  deriveUUID,
  normalizeMessages,
  reorderAttachmentsForAPI,
} from 'src/utils/messages.js'

const assistant = (uuid: string, blocks: number) =>
  ({
    type: 'assistant',
    uuid,
    timestamp: 't',
    message: {
      id: 'm1',
      role: 'assistant',
      content: Array.from({ length: blocks }, (_, i) => ({
        type: 'text',
        text: `b${i}`,
      })),
    },
  }) as unknown as Message

const user = (uuid: string, content: any, extra: Record<string, unknown> = {}) =>
  ({
    type: 'user',
    uuid,
    timestamp: 't',
    message: { role: 'user', content },
    ...extra,
  }) as unknown as Message

const parent = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

describe('normalizeMessages', () => {
  test('a single-block assistant message keeps its uuid', () => {
    const [out] = normalizeMessages([assistant(parent, 1)])
    expect(out?.type).toBe('assistant')
    expect(out?.uuid).toBe(parent)
    expect(out?.message.content).toEqual([{ type: 'text', text: 'b0' }])
  })

  test('a multi-block assistant message splits with derived uuids', () => {
    const out = normalizeMessages([assistant(parent, 2)])
    expect(out).toHaveLength(2)
    expect(out[0]?.uuid).toBe(deriveUUID(parent as never, 0))
    expect(out[1]?.uuid).toBe(deriveUUID(parent as never, 1))
    expect(out[0]?.message.content).toEqual([{ type: 'text', text: 'b0' }])
    expect(out[1]?.message.content).toEqual([{ type: 'text', text: 'b1' }])
  })

  test('messages after a multi-block one also get derived uuids', () => {
    const out = normalizeMessages([
      assistant(parent, 2),
      user('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'hi'),
    ])
    expect(out[2]?.uuid).toBe(
      deriveUUID('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' as never, 0),
    )
  })

  test('a string user message becomes one text block', () => {
    const [out] = normalizeMessages([user(parent, 'hello')])
    expect(out?.message.content).toEqual([{ type: 'text', text: 'hello' }])
    expect(out?.uuid).toBe(parent)
  })

  test('a multi-block user message splits with derived uuids', () => {
    const out = normalizeMessages([
      user(parent, [
        { type: 'text', text: 'x' },
        { type: 'text', text: 'y' },
      ]),
    ])
    expect(out).toHaveLength(2)
    expect(out[0]?.uuid).toBe(deriveUUID(parent as never, 0))
    expect(out[1]?.uuid).toBe(deriveUUID(parent as never, 1))
  })

  test('assigns imagePasteIds per image block', () => {
    const out = normalizeMessages([
      user(
        parent,
        [
          { type: 'image', source: {} },
          { type: 'image', source: {} },
        ],
        { imagePasteIds: [10, 20] },
      ),
    ])
    expect(out[0]?.imagePasteIds).toEqual([10])
    expect(out[1]?.imagePasteIds).toEqual([20])
  })

  test('passes system, attachment and progress messages through', () => {
    const system = { type: 'system', uuid: 's', timestamp: 't' } as Message
    const attachment = {
      type: 'attachment',
      uuid: 'a',
      timestamp: 't',
      attachment: {},
    } as unknown as Message
    const progress = {
      type: 'progress',
      uuid: 'p',
      timestamp: 't',
      toolUseID: 'x',
    } as unknown as Message

    const out = normalizeMessages([system, attachment, progress])
    expect(out).toHaveLength(3)
    expect(out[0]).toBe(system)
    expect(out[1]).toBe(attachment)
    expect(out[2]).toBe(progress)
  })
})

describe('reorderAttachmentsForAPI', () => {
  const attachment = (uuid: string) =>
    ({ type: 'attachment', uuid, timestamp: 't', attachment: {} }) as unknown as Message

  const textUser = (uuid: string) => user(uuid, 'hi')
  const resultUser = (uuid: string) =>
    user(uuid, [{ type: 'tool_result', tool_use_id: 't' }])

  const labels = (messages: Message[]) =>
    messages.map(m =>
      m.type === 'attachment'
        ? `X:${m.uuid}`
        : m.type === 'assistant'
          ? `A:${m.uuid}`
          : `${m.type}:${m.uuid}`,
    )

  test('leaves attachments that already follow an assistant message alone', () => {
    const out = reorderAttachmentsForAPI([
      assistant('A', 1),
      attachment('X'),
      textUser('U1'),
    ])
    expect(labels(out)).toEqual(['A:A', 'X:X', 'user:U1'])
  })

  test('bubbles an attachment above plain user messages', () => {
    const out = reorderAttachmentsForAPI([
      textUser('U1'),
      attachment('X'),
      textUser('U2'),
    ])
    expect(labels(out)).toEqual(['X:X', 'user:U1', 'user:U2'])
  })

  test('bubbles an attachment above a tool result it would break', () => {
    const out = reorderAttachmentsForAPI([
      textUser('U1'),
      attachment('X'),
      resultUser('TR'),
    ])
    // The attachment must not sit between the tool_use and its tool_result.
    expect(labels(out)).toEqual(['X:X', 'user:U1', 'user:TR'])
  })

  test('keeps several attachments in their original order', () => {
    const out = reorderAttachmentsForAPI([
      assistant('A1', 1),
      attachment('X1'),
      attachment('X2'),
      assistant('A2', 1),
    ])
    expect(labels(out)).toEqual(['A:A1', 'X:X1', 'X:X2', 'A:A2'])
  })
})
