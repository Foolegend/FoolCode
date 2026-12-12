/**
 * ANSI escape sequence helpers (src/ink/termio/csi.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  csi,
  CSI_PREFIX,
  cursorBack,
  cursorDown,
  cursorForward,
  cursorMove,
  cursorPosition,
  cursorTo,
  cursorUp,
  eraseLine,
  eraseLines,
  eraseScreen,
  eraseToEndOfLine,
  eraseToStartOfLine,
  scrollDown,
  scrollUp,
  setScrollRegion,
} from 'src/ink/termio/csi.js'

describe('csi', () => {
  test('builds a sequence with one parameter', () => {
    expect(csi('H')).toBe(`${CSI_PREFIX}H`)
  })

  test('builds a sequence with several parameters', () => {
    expect(csi(3, 4, 'H')).toBe(`${CSI_PREFIX}3;4H`)
  })

  test('an empty sequence is just the prefix', () => {
    expect(csi()).toBe(CSI_PREFIX)
  })
})

describe('cursor movement', () => {
  test('moves up and down', () => {
    expect(cursorUp(2)).toBe(`${CSI_PREFIX}2A`)
    expect(cursorDown(3)).toBe(`${CSI_PREFIX}3B`)
  })

  test('moves forward and back', () => {
    expect(cursorForward()).toBe(`${CSI_PREFIX}1C`)
    expect(cursorBack(4)).toBe(`${CSI_PREFIX}4D`)
  })

  test('a zero distance emits nothing', () => {
    expect(cursorUp(0)).toBe('')
    expect(cursorDown(0)).toBe('')
    expect(cursorForward(0)).toBe('')
    expect(cursorBack(0)).toBe('')
  })

  test('moves to a column and a position', () => {
    expect(cursorTo(7)).toBe(`${CSI_PREFIX}7G`)
    expect(cursorPosition(2, 3)).toBe(`${CSI_PREFIX}2;3H`)
  })

  test('moves by an offset', () => {
    expect(cursorMove(2, 0)).toBe(`${CSI_PREFIX}2C`)
    expect(cursorMove(-2, 0)).toBe(`${CSI_PREFIX}2D`)
    expect(cursorMove(0, 1)).toBe(`${CSI_PREFIX}1B`)
    expect(cursorMove(0, -1)).toBe(`${CSI_PREFIX}1A`)
  })
})

describe('erasing', () => {
  test('erases the line variants', () => {
    expect(eraseToEndOfLine()).toBe(`${CSI_PREFIX}K`)
    expect(eraseToStartOfLine()).toBe(`${CSI_PREFIX}1K`)
    expect(eraseLine()).toBe(`${CSI_PREFIX}2K`)
  })

  test('erases the screen variants', () => {
    expect(eraseScreen()).toBe(`${CSI_PREFIX}2J`)
  })

  test('erases several lines', () => {
    const result = eraseLines(2)
    expect(result).toContain(`${CSI_PREFIX}2K`)
    expect(result).toContain(`${CSI_PREFIX}1A`)
  })

  test('erasing zero lines emits nothing', () => {
    expect(eraseLines(0)).toBe('')
  })
})

describe('scrolling', () => {
  test('scrolls up and down', () => {
    expect(scrollUp(2)).toBe(`${CSI_PREFIX}2S`)
    expect(scrollDown()).toBe(`${CSI_PREFIX}1T`)
  })

  test('a zero distance emits nothing', () => {
    expect(scrollUp(0)).toBe('')
    expect(scrollDown(0)).toBe('')
  })

  test('sets the scroll region', () => {
    expect(setScrollRegion(2, 10)).toBe(`${CSI_PREFIX}2;10r`)
  })
})
