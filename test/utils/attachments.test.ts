/**
 * Attachment helpers (src/utils/attachments.ts).
 *
 * Only the pure parsing/selection helpers are covered here — the attachment
 * producers read files and query tools.
 */
import { describe, expect, test } from 'bun:test'

import type { Message } from 'src/types/message.js'
import {
  collectRecentSuccessfulTools,
  extractAgentMentions,
  extractAtMentionedFiles,
  extractMcpResourceMentions,
  filterToBundledAndMcp,
  getVerifyPlanReminderTurnCount,
  memoryHeader,
  parseAtMentionedFileLines,
} from 'src/utils/attachments.js'

const user = (content: any, overrides: Record<string, unknown> = {}) =>
  ({
    type: 'user',
    message: { role: 'user', content },
    isMeta: false,
    uuid: 'u',
    timestamp: '',
    ...overrides,
  }) as unknown as Message

const assistant = (content: any) =>
  ({
    type: 'assistant',
    message: { role: 'assistant', content },
    uuid: 'a',
    timestamp: '',
  }) as unknown as Message

describe('extractAtMentionedFiles', () => {
  test('extracts plain @mentions', () => {
    expect(extractAtMentionedFiles('foo bar @baz moo')).toEqual(['baz'])
  })

  test('extracts quoted paths with spaces', () => {
    expect(extractAtMentionedFiles('check @"my file.txt" please')).toEqual([
      'my file.txt',
    ])
  })

  test('keeps line-range suffixes', () => {
    expect(extractAtMentionedFiles('look at @file.txt#L10-20')).toEqual([
      'file.txt#L10-20',
    ])
  })

  test('deduplicates', () => {
    expect(extractAtMentionedFiles('@a and @a')).toEqual(['a'])
  })

  test('does not match an @ inside a word', () => {
    expect(extractAtMentionedFiles('mail me at foo@bar.com')).toEqual([])
  })

  test('skips a quoted agent mention', () => {
    expect(extractAtMentionedFiles('ask @"code-reviewer (agent)"')).toEqual([])
  })
})

describe('extractMcpResourceMentions', () => {
  test('extracts server:uri mentions', () => {
    expect(extractMcpResourceMentions('@server1:resource/path')).toEqual([
      'server1:resource/path',
    ])
  })

  test('ignores a mention without a colon', () => {
    expect(extractMcpResourceMentions('@plain')).toEqual([])
  })
})

describe('extractAgentMentions', () => {
  test('extracts the legacy agent- prefix', () => {
    expect(extractAgentMentions('@agent-code-reviewer')).toEqual([
      'agent-code-reviewer',
    ])
  })

  test('extracts the quoted autocomplete form', () => {
    expect(extractAgentMentions('ask @"code-reviewer (agent)"')).toEqual([
      'code-reviewer',
    ])
  })

  test('deduplicates', () => {
    expect(
      extractAgentMentions('@"code-reviewer (agent)" and @agent-code-reviewer'),
    ).toEqual(['code-reviewer', 'agent-code-reviewer'])
  })
})

describe('parseAtMentionedFileLines', () => {
  test('parses a plain filename', () => {
    expect(parseAtMentionedFileLines('file.txt')).toEqual({ filename: 'file.txt' })
  })

  test('parses a line range', () => {
    expect(parseAtMentionedFileLines('file.txt#L10-20')).toEqual({
      filename: 'file.txt',
      lineStart: 10,
      lineEnd: 20,
    })
  })

  test('a single line is both start and end', () => {
    expect(parseAtMentionedFileLines('file.txt#L7')).toEqual({
      filename: 'file.txt',
      lineStart: 7,
      lineEnd: 7,
    })
  })

  test('drops a non-line-range fragment', () => {
    expect(parseAtMentionedFileLines('file.txt#heading')).toEqual({
      filename: 'file.txt',
    })
  })
})

describe('memoryHeader', () => {
  test('mentions when the memory was saved', () => {
    expect(memoryHeader('m.md', Date.now())).toContain('Memory (saved')
    expect(memoryHeader('m.md', Date.now())).toContain('m.md:')
  })

  test('warns about a stale memory', () => {
    const header = memoryHeader('m.md', Date.now() - 1000 * 60 * 60 * 24 * 30)
    expect(header).toContain('30 days old')
    expect(header).toContain('Memory: m.md:')
  })
})

describe('getVerifyPlanReminderTurnCount', () => {
  const planExit = {
    type: 'attachment',
    attachment: { type: 'plan_mode_exit' },
    uuid: 'x',
    timestamp: '',
  } as unknown as Message

  test('counts the human turns since plan mode exit', () => {
    expect(
      getVerifyPlanReminderTurnCount([
        planExit,
        user('a'),
        assistant([]),
        user('b'),
      ]),
    ).toBe(2)
  })

  test('is zero without a plan mode exit marker', () => {
    expect(getVerifyPlanReminderTurnCount([user('a'), assistant([]), user('b')])).toBe(
      0,
    )
  })
})

describe('collectRecentSuccessfulTools', () => {
  const last = user('go')
  const toolUse = assistant([
    { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
  ])
  const result = (isError: boolean) =>
    user([{ type: 'tool_result', tool_use_id: 't1', is_error: isError }], {
      toolUseResult: {},
    })

  test('collects a tool that succeeded in this turn', () => {
    expect(collectRecentSuccessfulTools([toolUse, result(false), last], last)).toEqual(
      ['Bash'],
    )
  })

  test('skips a tool that errored', () => {
    expect(collectRecentSuccessfulTools([toolUse, result(true), last], last)).toEqual(
      [],
    )
  })

  test('stops at the previous human turn', () => {
    expect(
      collectRecentSuccessfulTools(
        [toolUse, result(false), user('prev'), last],
        last,
      ),
    ).toEqual([])
  })
})

describe('filterToBundledAndMcp', () => {
  const command = (name: string, loadedFrom: string) =>
    ({ name, loadedFrom }) as never

  test('keeps only bundled and mcp commands', () => {
    const filtered = filterToBundledAndMcp([
      command('a', 'bundled'),
      command('b', 'mcp'),
      command('c', 'user'),
    ])
    expect(filtered.map(c => c.name)).toEqual(['a', 'b'])
  })

  test('falls back to bundled-only past the listing cap', () => {
    const commands = [
      ...Array.from({ length: 31 }, (_, i) => command(`b${i}`, 'bundled')),
      ...Array.from({ length: 5 }, (_, i) => command(`m${i}`, 'mcp')),
    ]
    const filtered = filterToBundledAndMcp(commands)
    expect(filtered.every(c => (c as { loadedFrom: string }).loadedFrom === 'bundled')).toBe(
      true,
    )
  })
})
