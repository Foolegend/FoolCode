'use strict'

/**
 * Headless tests for the git working-tree fallback parser.
 *
 * Run from the repository root:
 *   node vscode-extension/test/gitChanges.test.js
 */

const assert = require('node:assert')

const { parsePorcelainZ, parseNumstatZ } = require('../src/gitChanges')

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('an unstaged modification is reported once', () => {
  assert.deepStrictEqual(parsePorcelainZ(' M src/a.ts\0'), [
    { path: 'src/a.ts', untracked: false, deleted: false },
  ])
})

test('a staged modification is reported once', () => {
  assert.deepStrictEqual(parsePorcelainZ('M  src/a.ts\0'), [
    { path: 'src/a.ts', untracked: false, deleted: false },
  ])
})

test('a file staged and then modified is reported once', () => {
  assert.deepStrictEqual(parsePorcelainZ('MM src/a.ts\0'), [
    { path: 'src/a.ts', untracked: false, deleted: false },
  ])
})

test('an untracked file is marked untracked', () => {
  assert.deepStrictEqual(parsePorcelainZ('?? new file.ts\0'), [
    { path: 'new file.ts', untracked: true, deleted: false },
  ])
})

test('an untracked directory summary is skipped', () => {
  assert.deepStrictEqual(parsePorcelainZ('?? build/\0?? keep.ts\0'), [
    { path: 'keep.ts', untracked: true, deleted: false },
  ])
})

test('a working-tree deletion is marked deleted', () => {
  assert.deepStrictEqual(parsePorcelainZ(' D gone.ts\0'), [
    { path: 'gone.ts', untracked: false, deleted: true },
  ])
})

test('a staged deletion is marked deleted', () => {
  assert.deepStrictEqual(parsePorcelainZ('D  gone.ts\0'), [
    { path: 'gone.ts', untracked: false, deleted: true },
  ])
})

test('a rename reports the destination and its source', () => {
  assert.deepStrictEqual(parsePorcelainZ('R  new.ts\0old.ts\0'), [
    {
      path: 'new.ts',
      untracked: false,
      deleted: false,
      renamedFrom: 'old.ts',
    },
  ])
})

test('a rename with a worktree edit does not emit the source as a file', () => {
  assert.deepStrictEqual(parsePorcelainZ('RM new.ts\0old.ts\0 M other.ts\0'), [
    {
      path: 'new.ts',
      untracked: false,
      deleted: false,
      renamedFrom: 'old.ts',
    },
    { path: 'other.ts', untracked: false, deleted: false },
  ])
})

test('a rename deleted in the worktree is marked deleted', () => {
  assert.deepStrictEqual(parsePorcelainZ('RD new.ts\0old.ts\0'), [
    {
      path: 'new.ts',
      untracked: false,
      deleted: true,
      renamedFrom: 'old.ts',
    },
  ])
})

test('paths keep their spaces and slashes', () => {
  assert.deepStrictEqual(parsePorcelainZ(' M src/a b/c.ts\0'), [
    { path: 'src/a b/c.ts', untracked: false, deleted: false },
  ])
})

test('ignored entries and header lines are skipped', () => {
  assert.deepStrictEqual(
    parsePorcelainZ('# branch.oid abc\0!! ignored.ts\0 M kept.ts\0'),
    [{ path: 'kept.ts', untracked: false, deleted: false }],
  )
})

test('empty and truncated output yields nothing', () => {
  assert.deepStrictEqual(parsePorcelainZ(''), [])
  assert.deepStrictEqual(parsePorcelainZ('\0\0'), [])
  assert.deepStrictEqual(parsePorcelainZ(' M'), [])
  assert.deepStrictEqual(parsePorcelainZ(undefined), [])
})

test('numstat maps each path to its line counts', () => {
  const stats = parseNumstatZ('152\t9\tsrc/a.ts\0' + '1\t0\tnew file.ts\0')
  assert.deepStrictEqual([...stats], [
    ['src/a.ts', { added: 152, removed: 9 }],
    ['new file.ts', { added: 1, removed: 0 }],
  ])
})

test('numstat treats binary markers as zero counts', () => {
  assert.deepStrictEqual([...parseNumstatZ('-\t-\timg.png\0')], [
    ['img.png', { added: 0, removed: 0 }],
  ])
})

test('numstat ignores empty and malformed records', () => {
  assert.deepStrictEqual([...parseNumstatZ('')], [])
  assert.deepStrictEqual([...parseNumstatZ('\0\0')], [])
  assert.deepStrictEqual([...parseNumstatZ('no-tabs-here\0')], [])
  assert.deepStrictEqual([...parseNumstatZ(undefined)], [])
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
