'use strict'

/**
 * Headless tests for @file composer references inserted by the context menus.
 *
 * Run from the repository root:
 *   node vscode-extension/test/composerReference.test.js
 */

const assert = require('node:assert')
const path = require('node:path')

const {
  mentionForFile,
  mentionForSelection,
} = require('../src/composerReference')

function toPosix(value) {
  return value.split(path.sep).join('/')
}

const tests = []
function test(name, fn) {
  tests.push({ name, fn })
}

test('uses a path relative to the session cwd', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const file = path.join(cwd, 'src', 'a.ts')
  assert.strictEqual(mentionForFile(file, cwd), '@src/a.ts ')
})

test('keeps an absolute path outside the cwd', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const file = path.join(cwd, '..', 'other.ts')
  assert.strictEqual(mentionForFile(file, cwd), `@${toPosix(file)} `)
})

test('quotes paths containing spaces', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const file = path.join(cwd, 'src', 'my file.ts')
  assert.strictEqual(mentionForFile(file, cwd), '@"src/my file.ts" ')
})

test('adds a line range for selections', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const file = path.join(cwd, 'src', 'a.ts')
  assert.strictEqual(
    mentionForSelection(file, cwd, 3, 5),
    '@src/a.ts#L3-5 ',
  )
  assert.strictEqual(
    mentionForSelection(file, cwd, 7, 7),
    '@src/a.ts#L7 ',
  )
})

test('keeps the range inside the quotes for paths with spaces', () => {
  const cwd = path.join(path.sep === '\\' ? 'C:\\work' : '/work', 'project')
  const file = path.join(cwd, 'src', 'my file.ts')
  assert.strictEqual(
    mentionForSelection(file, cwd, 2, 4),
    '@"src/my file.ts#L2-4" ',
  )
})

test('returns an empty string without a path', () => {
  assert.strictEqual(mentionForFile('', '/work'), '')
  assert.strictEqual(mentionForSelection(undefined, '/work', 1, 1), '')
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
