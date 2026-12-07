'use strict'

/**
 * Headless tests for persisted changed-files review state.
 *
 * Run from the repository root:
 *   node vscode-extension/test/reviewState.test.js
 */

const assert = require('node:assert')

const {
  serializeReviewState,
  restoreReviewState,
} = require('../src/reviewState')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('serializes and restores accepted hunks and baseline content', () => {
  const acceptedHunks = new Set(['/work/a.ts:abc123'])
  const acceptedBaselines = new Map([['/work/a.ts', 'const a = 1\n']])

  const stored = serializeReviewState(acceptedHunks, acceptedBaselines)
  const restored = restoreReviewState(stored, () => {
    throw new Error('should use stored content')
  })

  assert.deepStrictEqual([...restored.acceptedHunks], ['/work/a.ts:abc123'])
  assert.strictEqual(restored.acceptedBaselines.get('/work/a.ts'), 'const a = 1\n')
})

test('large baselines are stored as a hash and restored from disk', () => {
  const large = 'x'.repeat(600 * 1024)
  const stored = serializeReviewState(new Set(), new Map([['/big', large]]))

  assert.strictEqual(stored.acceptedFiles[0].content, undefined)
  assert.ok(stored.acceptedFiles[0].hash)

  const restored = restoreReviewState(stored, filePath => {
    assert.strictEqual(filePath, '/big')
    return large
  })
  assert.strictEqual(restored.acceptedBaselines.get('/big'), large)
})

test('hash-only entries are dropped when the file changed since accepting', () => {
  const large = 'x'.repeat(600 * 1024)
  const stored = serializeReviewState(new Set(), new Map([['/big', large]]))

  const restored = restoreReviewState(stored, () => 'something else')
  assert.strictEqual(restored.acceptedBaselines.size, 0)
})

test('tampered stored content is ignored', () => {
  const stored = {
    version: 1,
    acceptedHunks: [],
    acceptedFiles: [
      { path: '/work/a.ts', hash: 'deadbeef', content: 'evil()' },
    ],
  }

  const restored = restoreReviewState(stored, () => '')
  assert.strictEqual(restored.acceptedBaselines.size, 0)
})

test('malformed state restores as empty', () => {
  for (const input of [undefined, null, {}, { version: 99 }]) {
    const restored = restoreReviewState(input, () => '')
    assert.strictEqual(restored.acceptedHunks.size, 0)
    assert.strictEqual(restored.acceptedBaselines.size, 0)
    assert.strictEqual(restored.acceptedDeletions.size, 0)
  }
})

test('accepted deletions survive a round trip', () => {
  const stored = serializeReviewState(
    new Set(),
    new Map(),
    new Set(['/work/gone.ts']),
  )
  assert.deepStrictEqual(stored.acceptedDeletions, ['/work/gone.ts'])

  const restored = restoreReviewState(stored, () => '')
  assert.deepStrictEqual([...restored.acceptedDeletions], ['/work/gone.ts'])
})

test('state written before deletions were tracked restores without them', () => {
  const restored = restoreReviewState(
    { version: 1, acceptedHunks: [], acceptedFiles: [] },
    () => '',
  )
  assert.strictEqual(restored.acceptedDeletions.size, 0)
})

let failed = 0
for (const { name, fn } of tests) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed++
    console.error(`not ok - ${name}`)
    console.error(error)
  }
}

if (failed > 0) {
  console.error(`\n${failed} TEST(S) FAILED`)
  process.exit(1)
}
console.log(`\nALL ${tests.length} TESTS PASSED`)
