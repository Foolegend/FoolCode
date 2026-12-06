'use strict'

/**
 * Headless tests for the per-hunk line diff.
 *
 * Run from the repository root:
 *   node vscode-extension/test/lineDiff.test.js
 */

const assert = require('node:assert')

const {
  splitLines,
  computeHunks,
  hunkSignature,
  applyAcceptedHunksToLines,
  revertHunk,
} = require('../src/lineDiff')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('splitLines handles empty text, trailing newlines, and CRLF', () => {
  assert.deepStrictEqual(splitLines(''), [])
  assert.deepStrictEqual(splitLines('a'), ['a'])
  assert.deepStrictEqual(splitLines('a\n'), ['a', ''])
  assert.deepStrictEqual(splitLines('a\r\nb'), ['a', 'b'])
})

test('identical text has no hunks', () => {
  assert.deepStrictEqual(computeHunks('a\nb\n', 'a\nb\n'), [])
})

test('replacement produces one hunk', () => {
  assert.deepStrictEqual(computeHunks('a\nb\nc', 'a\nx\nc'), [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 },
  ])
})

test('insertion, deletion, and append produce hunks', () => {
  assert.deepStrictEqual(computeHunks('a\nc', 'a\nb\nc'), [
    { oldStart: 1, oldLines: 0, newStart: 1, newLines: 1 },
  ])
  assert.deepStrictEqual(computeHunks('a\nb\nc', 'a\nc'), [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 0 },
  ])
  assert.deepStrictEqual(computeHunks('a', 'a\nb'), [
    { oldStart: 1, oldLines: 0, newStart: 1, newLines: 1 },
  ])
})

test('separate changes produce separate hunks', () => {
  assert.deepStrictEqual(computeHunks('a\nb\nc\nd\ne', 'A\nb\nc\nd\nE'), [
    { oldStart: 0, oldLines: 1, newStart: 0, newLines: 1 },
    { oldStart: 4, oldLines: 1, newStart: 4, newLines: 1 },
  ])
})

test('CRLF input diffs by line', () => {
  assert.deepStrictEqual(computeHunks('a\r\nb\r\nc', 'a\r\nx\r\nc'), [
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 },
  ])
})

test('revertHunk restores only the selected hunk', () => {
  const beforeText = 'a\nb\nc\nd'
  const afterText = 'a\nX\nc\nY'
  const before = splitLines(beforeText)
  const after = splitLines(afterText)
  const hunks = computeHunks(beforeText, afterText)

  const reverted = revertHunk(after, before, hunks[0])
  assert.deepStrictEqual(reverted, ['a', 'b', 'c', 'Y'])
})

test('accepting one hunk removes only that hunk from the diff', () => {
  const beforeText = 'a\nb\nc'
  const afterText = 'a\nB\nc\nd'
  const before = splitLines(beforeText)
  const after = splitLines(afterText)
  const hunks = computeHunks(beforeText, afterText)
  assert.strictEqual(hunks.length, 2)

  const first = hunkSignature(hunks[0], before, after)
  const second = hunkSignature(hunks[1], before, after)

  const onlyFirst = applyAcceptedHunksToLines(
    before,
    after,
    hunks,
    new Set([first]),
  )
  assert.deepStrictEqual(onlyFirst, ['a', 'B', 'c'])
  const remaining = computeHunks(onlyFirst.join('\n'), afterText)
  assert.strictEqual(remaining.length, 1)
  assert.strictEqual(
    hunkSignature(remaining[0], onlyFirst, after),
    second,
  )

  const all = applyAcceptedHunksToLines(
    before,
    after,
    hunks,
    new Set([first, second]),
  )
  assert.deepStrictEqual(all, after)
  assert.deepStrictEqual(computeHunks(all.join('\n'), afterText), [])
})

test('an empty accepted set leaves the baseline untouched', () => {
  const before = splitLines('a\nb\nc')
  const after = splitLines('a\nB\nc')
  const hunks = computeHunks('a\nb\nc', 'a\nB\nc')
  assert.deepStrictEqual(
    applyAcceptedHunksToLines(before, after, hunks, new Set()),
    before,
  )
})

test('hunk signatures survive line-position shifts', () => {
  const before1 = splitLines('a\nb\nc')
  const after1 = splitLines('a\nX\nc')
  const [hunk1] = computeHunks('a\nb\nc', 'a\nX\nc')
  const sig1 = hunkSignature(hunk1, before1, after1)

  const before2 = splitLines('top\na\nb\nc')
  const after2 = splitLines('top\na\nX\nc')
  const hunks2 = computeHunks('top\na\nb\nc', 'top\na\nX\nc')
  const sig2 = hunkSignature(hunks2[0], before2, after2)

  assert.strictEqual(sig1, sig2)
})

try {
  for (const { name, fn } of tests) {
    fn()
    console.log(`ok - ${name}`)
  }
  console.log(`\nALL ${tests.length} TESTS PASSED`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
