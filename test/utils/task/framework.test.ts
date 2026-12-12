/**
 * Task state helpers (src/utils/task/framework.ts).
 */
import { describe, expect, test } from 'bun:test'

import type { AppState } from 'src/state/AppState.js'
import {
  evictTerminalTask,
  getRunningTasks,
  updateTaskState,
} from 'src/utils/task/framework.js'
import type { TaskState } from 'src/tasks/types.js'

const task = (overrides: Partial<TaskState> = {}): TaskState =>
  ({
    id: 'task-1',
    type: 'local_bash',
    status: 'running',
    description: 'ls',
    startTime: 0,
    outputFile: '',
    outputOffset: 0,
    notified: false,
    ...overrides,
  }) as unknown as TaskState

const harness = (tasks: Record<string, TaskState> = {}) => {
  let state = { tasks } as unknown as AppState
  const setAppState = (updater: (prev: AppState) => AppState) => {
    state = updater(state)
  }
  return { get state() { return state }, setAppState }
}

describe('updateTaskState', () => {
  test('updates a task', () => {
    const h = harness({ 'task-1': task() })
    updateTaskState('task-1', h.setAppState, t => ({ ...t, status: 'completed' }))
    expect(h.state.tasks['task-1']?.status).toBe('completed')
  })

  test('ignores an unknown task', () => {
    const h = harness({ 'task-1': task() })
    const before = h.state
    updateTaskState('nope', h.setAppState, t => ({ ...t, status: 'completed' }))
    expect(h.state).toBe(before)
  })

  test('keeps the same state object when the updater is a no-op', () => {
    const h = harness({ 'task-1': task() })
    const before = h.state
    updateTaskState('task-1', h.setAppState, t => t)
    expect(h.state).toBe(before)
  })
})

describe('getRunningTasks', () => {
  test('only returns the running tasks', () => {
    const h = harness({
      a: task({ id: 'a', status: 'running' }),
      b: task({ id: 'b', status: 'completed' }),
      c: task({ id: 'c', status: 'pending' }),
    })
    const running = getRunningTasks(h.state)
    expect(running.map(t => t.id)).toEqual(['a'])
  })

  test('is empty without tasks', () => {
    const h = harness()
    expect(getRunningTasks(h.state)).toEqual([])
  })
})

describe('evictTerminalTask', () => {
  test('evicts a finished and notified task', () => {
    const h = harness({
      a: task({ id: 'a', status: 'completed', notified: true }),
    })
    evictTerminalTask('a', h.setAppState)
    expect(h.state.tasks['a']).toBeUndefined()
  })

  test('keeps a task that was not notified yet', () => {
    const h = harness({
      a: task({ id: 'a', status: 'completed', notified: false }),
    })
    evictTerminalTask('a', h.setAppState)
    expect(h.state.tasks['a']).toBeDefined()
  })

  test('keeps a running task', () => {
    const h = harness({
      a: task({ id: 'a', status: 'running', notified: true }),
    })
    evictTerminalTask('a', h.setAppState)
    expect(h.state.tasks['a']).toBeDefined()
  })

  test('keeps the other tasks', () => {
    const h = harness({
      a: task({ id: 'a', status: 'completed', notified: true }),
      b: task({ id: 'b', status: 'running' }),
    })
    evictTerminalTask('a', h.setAppState)
    expect(Object.keys(h.state.tasks)).toEqual(['b'])
  })
})
