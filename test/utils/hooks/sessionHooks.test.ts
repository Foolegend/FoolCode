/**
 * Session hook registry (src/utils/hooks/sessionHooks.ts).
 */
import { describe, expect, test } from 'bun:test'

import type { AppState } from 'src/state/AppState.js'
import {
  addFunctionHook,
  addSessionHook,
  clearSessionHooks,
  getSessionFunctionHooks,
  getSessionHookCallback,
  getSessionHooks,
  removeFunctionHook,
  removeSessionHook,
} from 'src/utils/hooks/sessionHooks.js'
import type { HookCommand } from 'src/utils/settings/types.js'

const commandHook = (command: string): HookCommand =>
  ({ type: 'command', command }) as HookCommand

const harness = () => {
  const state = { sessionHooks: new Map() } as unknown as AppState
  const setAppState = (updater: (prev: AppState) => AppState) => {
    updater(state)
  }
  return { state, setAppState }
}

describe('session hooks', () => {
  test('stores a command hook under its event and matcher', () => {
    const { state, setAppState } = harness()
    addSessionHook(
      setAppState,
      'session-1',
      'PreToolUse',
      'Bash',
      commandHook('echo hi'),
    )
    const hooks = getSessionHooks(state, 'session-1', 'PreToolUse')
    const matchers = hooks.get('PreToolUse')!
    expect(matchers).toHaveLength(1)
    expect(matchers[0]?.matcher).toBe('Bash')
    expect(matchers[0]?.hooks).toEqual([commandHook('echo hi')])
  })

  test('groups hooks with the same matcher', () => {
    const { state, setAppState } = harness()
    addSessionHook(
      setAppState,
      'session-1',
      'PreToolUse',
      'Bash',
      commandHook('first'),
    )
    addSessionHook(
      setAppState,
      'session-1',
      'PreToolUse',
      'Bash',
      commandHook('second'),
    )
    const matchers = getSessionHooks(state, 'session-1', 'PreToolUse').get(
      'PreToolUse',
    )!
    expect(matchers).toHaveLength(1)
    expect(matchers[0]?.hooks).toHaveLength(2)
  })

  test('keeps different matchers apart', () => {
    const { state, setAppState } = harness()
    addSessionHook(setAppState, 's', 'PreToolUse', 'Bash', commandHook('a'))
    addSessionHook(setAppState, 's', 'PreToolUse', 'Read', commandHook('b'))
    const matchers = getSessionHooks(state, 's', 'PreToolUse').get('PreToolUse')!
    expect(matchers).toHaveLength(2)
  })

  test('is empty for an unknown session', () => {
    const { state } = harness()
    expect(getSessionHooks(state, 'nope').size).toBe(0)
    expect(getSessionFunctionHooks(state, 'nope').size).toBe(0)
  })

  test('removes a hook by command', () => {
    const { state, setAppState } = harness()
    addSessionHook(setAppState, 's', 'PreToolUse', 'Bash', commandHook('a'))
    removeSessionHook(setAppState, 's', 'PreToolUse', commandHook('a'))
    expect(getSessionHooks(state, 's', 'PreToolUse').size).toBe(0)
  })

  test('finds a hook callback', () => {
    const { state, setAppState } = harness()
    const hook = commandHook('a')
    addSessionHook(setAppState, 's', 'PreToolUse', 'Bash', hook)
    const found = getSessionHookCallback(state, 's', 'PreToolUse', 'Bash', hook)
    expect(found?.hook).toEqual(hook)
  })

  test('returns nothing for an unknown hook', () => {
    const { state, setAppState } = harness()
    addSessionHook(setAppState, 's', 'PreToolUse', 'Bash', commandHook('a'))
    expect(
      getSessionHookCallback(state, 's', 'PreToolUse', 'Bash', commandHook('b')),
    ).toBeUndefined()
  })

  test('clears every hook of a session', () => {
    const { state, setAppState } = harness()
    addSessionHook(setAppState, 's', 'PreToolUse', 'Bash', commandHook('a'))
    addSessionHook(setAppState, 'other', 'PreToolUse', 'Bash', commandHook('b'))
    clearSessionHooks(setAppState, 's')
    expect(getSessionHooks(state, 's').size).toBe(0)
    expect(getSessionHooks(state, 'other').size).toBe(1)
  })
})

describe('session function hooks', () => {
  test('adds and finds a function hook', () => {
    const { state, setAppState } = harness()
    const id = addFunctionHook(
      setAppState,
      's',
      'PreToolUse',
      'Bash',
      () => true,
      'blocked',
      { id: 'fn-1' },
    )
    expect(id).toBe('fn-1')
    const matchers = getSessionFunctionHooks(state, 's', 'PreToolUse').get(
      'PreToolUse',
    )!
    expect(matchers[0]?.hooks).toHaveLength(1)
    expect(matchers[0]?.hooks[0]?.id).toBe('fn-1')
  })

  test('function hooks are not returned as regular session hooks', () => {
    const { state, setAppState } = harness()
    addFunctionHook(setAppState, 's', 'PreToolUse', 'Bash', () => true, 'x')
    const matchers = getSessionHooks(state, 's', 'PreToolUse').get('PreToolUse')!
    expect(matchers[0]?.hooks).toEqual([])
  })

  test('removes a function hook by id', () => {
    const { state, setAppState } = harness()
    addFunctionHook(setAppState, 's', 'PreToolUse', 'Bash', () => true, 'x', {
      id: 'fn-1',
    })
    addFunctionHook(setAppState, 's', 'PreToolUse', 'Bash', () => true, 'x', {
      id: 'fn-2',
    })
    removeFunctionHook(setAppState, 's', 'PreToolUse', 'fn-1')
    const matchers = getSessionFunctionHooks(state, 's', 'PreToolUse').get(
      'PreToolUse',
    )!
    expect(matchers[0]?.hooks.map(h => h.id)).toEqual(['fn-2'])
  })

  test('generates an id when none is given', () => {
    const { setAppState } = harness()
    const id = addFunctionHook(setAppState, 's', 'PreToolUse', 'Bash', () => true, 'x')
    expect(id).toStartWith('function-hook-')
  })
})
