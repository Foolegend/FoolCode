/**
 * Tool search utilities (src/utils/toolSearch.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test'

import type { Message } from 'src/types/message.js'
import {
  extractDiscoveredToolNames,
  getToolSearchMode,
  isToolReferenceBlock,
  modelSupportsToolReference,
} from 'src/utils/toolSearch.js'

const user = (content: any) =>
  ({
    type: 'user',
    message: { role: 'user', content },
    uuid: 'u',
    timestamp: '',
  }) as unknown as Message

describe('isToolReferenceBlock', () => {
  test('detects a tool_reference block', () => {
    expect(isToolReferenceBlock({ type: 'tool_reference' })).toBe(true)
  })

  test('rejects anything else', () => {
    expect(isToolReferenceBlock({ type: 'text' })).toBe(false)
    expect(isToolReferenceBlock(null)).toBe(false)
    expect(isToolReferenceBlock('tool_reference')).toBe(false)
  })
})

describe('extractDiscoveredToolNames', () => {
  const referenceResult = (name: string) =>
    user([
      {
        type: 'tool_result',
        tool_use_id: 't',
        content: [{ type: 'tool_reference', tool_name: name }],
      },
    ])

  test('finds tool_reference blocks inside tool results', () => {
    const names = extractDiscoveredToolNames([referenceResult('mcp__x__y')])
    expect([...names]).toEqual(['mcp__x__y'])
  })

  test('collects several references across messages', () => {
    const names = extractDiscoveredToolNames([
      referenceResult('a'),
      referenceResult('b'),
    ])
    expect([...names].sort()).toEqual(['a', 'b'])
  })

  test('reads the set carried on a compact boundary', () => {
    const boundary = {
      type: 'system',
      subtype: 'compact_boundary',
      compactMetadata: { preCompactDiscoveredTools: ['carried'] },
      uuid: 'b',
      timestamp: '',
    } as unknown as Message
    const names = extractDiscoveredToolNames([boundary, referenceResult('fresh')])
    expect([...names].sort()).toEqual(['carried', 'fresh'])
  })

  test('ignores tool results without references', () => {
    const names = extractDiscoveredToolNames([
      user([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'x' }] }]),
    ])
    expect(names.size).toBe(0)
  })

  test('ignores string content', () => {
    expect(extractDiscoveredToolNames([user('hello')]).size).toBe(0)
  })
})

describe('getToolSearchMode', () => {
  const saved = {
    enable: process.env.ENABLE_TOOL_SEARCH,
    kill: process.env.FOOL_CODE_DISABLE_EXPERIMENTAL_BETAS,
  }

  afterEach(() => {
    if (saved.enable === undefined) delete process.env.ENABLE_TOOL_SEARCH
    else process.env.ENABLE_TOOL_SEARCH = saved.enable
    if (saved.kill === undefined) delete process.env.FOOL_CODE_DISABLE_EXPERIMENTAL_BETAS
    else process.env.FOOL_CODE_DISABLE_EXPERIMENTAL_BETAS = saved.kill
  })

  const modeFor = (value: string | undefined) => {
    if (value === undefined) delete process.env.ENABLE_TOOL_SEARCH
    else process.env.ENABLE_TOOL_SEARCH = value
    return getToolSearchMode()
  }

  test('defaults to tst', () => {
    expect(modeFor(undefined)).toBe('tst')
  })

  test('parses the auto percentage forms', () => {
    expect(modeFor('auto')).toBe('tst-auto')
    expect(modeFor('auto:50')).toBe('tst-auto')
    expect(modeFor('auto:0')).toBe('tst')
    expect(modeFor('auto:100')).toBe('standard')
  })

  test('parses the boolean forms', () => {
    expect(modeFor('true')).toBe('tst')
    expect(modeFor('1')).toBe('tst')
    expect(modeFor('false')).toBe('standard')
    expect(modeFor('0')).toBe('standard')
    expect(modeFor('off')).toBe('standard')
  })

  test('the beta kill switch forces standard mode', () => {
    process.env.ENABLE_TOOL_SEARCH = 'true'
    process.env.FOOL_CODE_DISABLE_EXPERIMENTAL_BETAS = '1'
    expect(getToolSearchMode()).toBe('standard')
  })
})

describe('modelSupportsToolReference', () => {
  test('haiku models are unsupported', () => {
    expect(modelSupportsToolReference('claude-haiku-4-5')).toBe(false)
    expect(modelSupportsToolReference('HAIKU')).toBe(false)
  })

  test('newer models are assumed to support it', () => {
    expect(modelSupportsToolReference('claude-opus-4-6')).toBe(true)
    expect(modelSupportsToolReference('claude-sonnet-4-6')).toBe(true)
  })
})
