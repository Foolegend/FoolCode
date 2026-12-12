/**
 * Message relationship lookups (src/utils/messages.ts).
 *
 * These back the transcript renderer, which calls them once per render — so
 * their shape and the "resolved / errored / in-progress" bookkeeping matter.
 */
import { describe, expect, test } from 'bun:test'

import {
  buildMessageLookups,
  EMPTY_LOOKUPS,
  EMPTY_STRING_SET,
  getProgressMessagesFromLookup,
  getSiblingToolUseIDs,
  getSiblingToolUseIDsFromLookup,
  getToolResultIDs,
  getToolUseIDs,
  hasUnresolvedHooksFromLookup,
} from 'src/utils/messages.js'

const assistant = (id: string, toolUses: Array<[string, string]>) =>
  ({
    type: 'assistant',
    uuid: `a-${id}`,
    timestamp: '',
    message: {
      id,
      role: 'assistant',
      content: toolUses.map(([toolUseId, name]) => ({
        type: 'tool_use',
        id: toolUseId,
        name,
        input: {},
      })),
    },
  }) as never

const toolResult = (toolUseId: string, isError = false) =>
  ({
    type: 'user',
    uuid: `u-${toolUseId}`,
    timestamp: '',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError }],
    },
  }) as never

const progress = (toolUseId: string, data: Record<string, unknown>) =>
  ({
    type: 'progress',
    uuid: `p-${toolUseId}`,
    timestamp: '',
    toolUseID: 'x',
    parentToolUseID: toolUseId,
    data,
  }) as never

describe('getToolResultIDs', () => {
  test('maps each tool_use_id to its error flag', () => {
    expect(
      getToolResultIDs([toolResult('t1'), toolResult('t2', true)] as never),
    ).toEqual({ t1: false, t2: true })
  })

  test('ignores non-tool-result messages', () => {
    expect(getToolResultIDs([])).toEqual({})
  })
})

describe('getSiblingToolUseIDs', () => {
  const messages = [assistant('m1', [['t1', 'Bash'], ['t2', 'Read']])]

  test('returns the tool uses from the same assistant message', () => {
    const siblings = getSiblingToolUseIDs(toolResult('t1'), messages)
    expect([...siblings].sort()).toEqual(['t1', 't2'])
  })

  test('is empty without a matching tool use', () => {
    expect(getSiblingToolUseIDs(toolResult('nope'), messages).size).toBe(0)
  })
})

describe('buildMessageLookups', () => {
  const messages = [assistant('m1', [['t1', 'Bash'], ['t2', 'Read']])]
  const normalized = [
    toolResult('t1'),
    toolResult('t2', true),
    progress('t1', { type: 'hook_progress', hookEvent: 'PreToolUse' }),
  ]

  const lookups = buildMessageLookups(normalized as never, messages)

  test('indexes tool uses and their siblings', () => {
    expect([...lookups.toolUseByToolUseID.keys()].sort()).toEqual(['t1', 't2'])
    expect([...(lookups.siblingToolUseIDs.get('t1') ?? [])].sort()).toEqual([
      't1',
      't2',
    ])
  })

  test('tracks resolved and errored tool results', () => {
    expect([...lookups.resolvedToolUseIDs].sort()).toEqual(['t1', 't2'])
    expect([...lookups.erroredToolUseIDs]).toEqual(['t2'])
    expect(lookups.toolResultByToolUseID.get('t1')).toMatchObject({ uuid: 'u-t1' })
  })

  test('groups progress messages and hook counts', () => {
    expect(lookups.progressMessagesByToolUseID.get('t1')).toHaveLength(1)
    expect(lookups.inProgressHookCounts.get('t1')?.get('PreToolUse')).toBe(1)
  })

  test('records the normalized message count', () => {
    expect(lookups.normalizedMessageCount).toBe(3)
  })

  test('lookup accessors return the grouped data', () => {
    expect(getSiblingToolUseIDsFromLookup(toolResult('t1'), lookups).size).toBe(2)
    expect(getProgressMessagesFromLookup(toolResult('t1'), lookups)).toHaveLength(1)
  })

  test('an unresolved hook reports in progress', () => {
    expect(hasUnresolvedHooksFromLookup('t1', 'PreToolUse', lookups)).toBe(true)
    expect(hasUnresolvedHooksFromLookup('t1', 'PostToolUse', lookups)).toBe(false)
  })
})

describe('EMPTY_LOOKUPS / EMPTY_STRING_SET', () => {
  test('the empty lookups expose empty containers', () => {
    expect(EMPTY_LOOKUPS.normalizedMessageCount).toBe(0)
    expect(EMPTY_LOOKUPS.siblingToolUseIDs.size).toBe(0)
    expect(EMPTY_LOOKUPS.resolvedToolUseIDs.size).toBe(0)
  })

  test('an unknown tool use falls back to the shared empty set', () => {
    expect(getSiblingToolUseIDsFromLookup(toolResult('nope'), EMPTY_LOOKUPS)).toBe(
      EMPTY_STRING_SET,
    )
  })
})

describe('getToolUseIDs', () => {
  test('collects ids from normalized assistant messages', () => {
    const normalizedAssistant = {
      type: 'assistant',
      uuid: 'a',
      timestamp: '',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 't9', name: 'Bash', input: {} }],
      },
    }
    expect([...getToolUseIDs([normalizedAssistant as never])]).toEqual(['t9'])
  })

  test('ignores other message shapes', () => {
    expect(getToolUseIDs([toolResult('t1')] as never).size).toBe(0)
  })
})
