/**
 * Hook event bus (src/utils/hooks/hookEvents.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test'

import {
  clearHookEventState,
  emitHookResponse,
  emitHookStarted,
  registerHookEventHandler,
  setAllHookEventsEnabled,
} from 'src/utils/hooks/hookEvents.js'

type Event = { type: string; hookEvent?: string }

describe('hook events', () => {
  afterEach(() => {
    registerHookEventHandler(null)
    setAllHookEventsEnabled(false)
    clearHookEventState()
  })

  test('delivers the started event to a registered handler', () => {
    const events: Event[] = []
    registerHookEventHandler(event => events.push(event))
    emitHookStarted('id-1', 'my-hook', 'SessionStart')
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('started')
  })

  test('buffers the events until a handler registers', () => {
    emitHookStarted('id-1', 'my-hook', 'SessionStart')
    const events: Event[] = []
    registerHookEventHandler(event => events.push(event))
    expect(events).toHaveLength(1)
  })

  test('drops the non-lifecycle events when they are disabled', () => {
    const events: Event[] = []
    registerHookEventHandler(event => events.push(event))
    setAllHookEventsEnabled(false)
    emitHookStarted('id-1', 'my-hook', 'PostToolUse')
    expect(events).toHaveLength(0)
  })

  test('emits the non-lifecycle events when they are enabled', () => {
    const events: Event[] = []
    registerHookEventHandler(event => events.push(event))
    setAllHookEventsEnabled(true)
    emitHookStarted('id-1', 'my-hook', 'PostToolUse')
    expect(events).toHaveLength(1)
  })

  test('emits the response event when the events are enabled', () => {
    const events: Event[] = []
    registerHookEventHandler(event => events.push(event))
    setAllHookEventsEnabled(true)
    emitHookResponse({
      hookId: 'id-1',
      hookName: 'my-hook',
      hookEvent: 'PostToolUse',
      output: 'done',
      stdout: '',
      stderr: '',
      exitCode: 0,
      outcome: 'success',
    })
    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('response')
  })

  test('ignores the events without a handler', () => {
    registerHookEventHandler(null)
    expect(() => emitHookStarted('id-1', 'my-hook', 'PreToolUse')).not.toThrow()
  })
})
