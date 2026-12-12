/**
 * Early input capture (src/utils/earlyInput.ts).
 */
import { afterEach, describe, expect, test } from 'bun:test'

import {
  consumeEarlyInput,
  hasEarlyInput,
  isCapturingEarlyInput,
  seedEarlyInput,
  stopCapturingEarlyInput,
} from 'src/utils/earlyInput.js'

describe('early input', () => {
  afterEach(() => {
    consumeEarlyInput()
  })

  test('has no input by default', () => {
    expect(hasEarlyInput()).toBe(false)
  })

  test('seeds the buffer', () => {
    seedEarlyInput('hello')
    expect(hasEarlyInput()).toBe(true)
  })

  test('consumes and clears the buffer', () => {
    seedEarlyInput('hello')
    expect(consumeEarlyInput()).toBe('hello')
    expect(hasEarlyInput()).toBe(false)
    expect(consumeEarlyInput()).toBe('')
  })

  test('trims the buffered text', () => {
    seedEarlyInput('  hello  ')
    expect(consumeEarlyInput()).toBe('hello')
  })

  test('is not capturing when stdin is not a TTY', () => {
    stopCapturingEarlyInput()
    expect(isCapturingEarlyInput()).toBe(false)
  })
})
