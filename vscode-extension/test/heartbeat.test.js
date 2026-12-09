'use strict'

/**
 * Headless tests for the long-turn heartbeat.
 *
 * Run from the repository root:
 *   node vscode-extension/test/heartbeat.test.js
 */

const assert = require('node:assert')

const {
  createHeartbeatState,
  startTurn,
  endTurn,
  noteActivity,
  toolStarted,
  toolFinished,
  toolLabel,
  snapshot,
  formatElapsed,
  describeTools,
  describeSnapshot,
} = require('../src/heartbeat')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('a fresh state is idle', () => {
  const state = createHeartbeatState()
  assert.strictEqual(state.active, false)
  assert.strictEqual(snapshot(state).active, false)
  assert.strictEqual(snapshot(state).elapsedMs, 0)
})

test('a turn reports the elapsed time', () => {
  const state = createHeartbeatState()
  startTurn(state, 1000)
  const snap = snapshot(state, 61000)
  assert.strictEqual(snap.active, true)
  assert.strictEqual(snap.elapsedMs, 60000)
  assert.strictEqual(snap.idleMs, 60000)
})

test('activity resets the idle timer but not the elapsed time', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  noteActivity(state, 30000)
  const snap = snapshot(state, 45000)
  assert.strictEqual(snap.elapsedMs, 45000)
  assert.strictEqual(snap.idleMs, 15000)
})

test('a tool is running until its result arrives', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  toolStarted(state, { id: 't1', name: 'Bash', label: 'npm test' }, 1000)
  let snap = snapshot(state, 5000)
  assert.strictEqual(snap.tools.length, 1)
  assert.strictEqual(snap.tools[0].name, 'Bash')
  assert.strictEqual(snap.tools[0].label, 'npm test')

  toolFinished(state, 't1', 4000)
  snap = snapshot(state, 5000)
  assert.strictEqual(snap.tools.length, 0)
})

test('ending a turn clears the tools and the clock', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  toolStarted(state, { id: 't1', name: 'Read' }, 10)
  endTurn(state)
  const snap = snapshot(state, 100000)
  assert.strictEqual(snap.active, false)
  assert.strictEqual(snap.elapsedMs, 0)
  assert.strictEqual(snap.tools.length, 0)
})

test('a new turn restarts the clock', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  endTurn(state)
  startTurn(state, 100000)
  assert.strictEqual(snapshot(state, 110000).elapsedMs, 10000)
})

test('activity is ignored while no turn is running', () => {
  const state = createHeartbeatState()
  noteActivity(state, 5000)
  assert.strictEqual(state.lastActivityAt, 0)
})

test('tool labels describe the call without dumping everything', () => {
  assert.strictEqual(toolLabel('Bash', { command: 'npm run build' }), 'npm run build')
  assert.strictEqual(toolLabel('Read', { file_path: 'C:\\repo\\a.ts' }), 'C:\\repo\\a.ts')
  assert.strictEqual(toolLabel('Glob', { pattern: '**/*.ts' }), '**/*.ts')
  assert.strictEqual(toolLabel('Unknown', { secret: 'x' }), '')
})

test('elapsed time is formatted for humans', () => {
  assert.strictEqual(formatElapsed(0), '0 秒')
  assert.strictEqual(formatElapsed(45000), '45 秒')
  assert.strictEqual(formatElapsed(90000), '1 分 30 秒')
  assert.strictEqual(formatElapsed(3600000), '1 小时 0 分')
})

test('tools are summarized', () => {
  assert.strictEqual(describeTools([]), '')
  assert.strictEqual(describeTools([{ name: 'Bash' }]), 'Bash')
  assert.strictEqual(
    describeTools([{ name: 'Bash' }, { name: 'Read' }]),
    'Bash、Read',
  )
  assert.strictEqual(
    describeTools([
      { name: 'Bash' },
      { name: 'Read' },
      { name: 'Write' },
      { name: 'Edit' },
    ]),
    'Bash、Read、Write 等 4 个工具',
  )
})

test('the summary names the tool, the elapsed time and a stall', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  toolStarted(state, { id: 't1', name: 'Bash' }, 0)
  noteActivity(state, 120000)
  const summary = describeSnapshot(snapshot(state, 300000))
  assert.ok(summary.includes('Bash'), summary)
  assert.ok(summary.includes('已用时 5 分 0 秒'), summary)
  assert.ok(summary.includes('3 分 0 秒无新进展'), summary)
})

test('a busy turn reports no stall', () => {
  const state = createHeartbeatState()
  startTurn(state, 0)
  noteActivity(state, 290000)
  const summary = describeSnapshot(snapshot(state, 300000))
  assert.ok(!summary.includes('无新进展'), summary)
})

let failed = 0
for (const { name, fn } of tests) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok - ${name}`)
    console.error(error.stack)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`)
process.exit(failed === 0 ? 0 : 1)
