/**
 * Keybinding parsing and display (src/keybindings/parser.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  chordToDisplayString,
  chordToString,
  keystrokeToDisplayString,
  keystrokeToString,
  parseBindings,
  parseChord,
  parseKeystroke,
} from 'src/keybindings/parser.js'

describe('parseKeystroke', () => {
  test('parses modifiers and a key', () => {
    expect(parseKeystroke('ctrl+shift+k')).toEqual({
      key: 'k',
      ctrl: true,
      alt: false,
      shift: true,
      meta: false,
      super: false,
    })
  })

  test('accepts modifier aliases', () => {
    expect(parseKeystroke('control+k').ctrl).toBe(true)
    expect(parseKeystroke('opt+k').alt).toBe(true)
    expect(parseKeystroke('option+k').alt).toBe(true)
    expect(parseKeystroke('meta+k').meta).toBe(true)
    expect(parseKeystroke('cmd+k').super).toBe(true)
    expect(parseKeystroke('command+k').super).toBe(true)
    expect(parseKeystroke('super+k').super).toBe(true)
    expect(parseKeystroke('win+k').super).toBe(true)
  })

  test('maps named keys to their internal names', () => {
    expect(parseKeystroke('esc').key).toBe('escape')
    expect(parseKeystroke('return').key).toBe('enter')
    expect(parseKeystroke('space').key).toBe(' ')
    expect(parseKeystroke('↑').key).toBe('up')
    expect(parseKeystroke('↓').key).toBe('down')
    expect(parseKeystroke('←').key).toBe('left')
    expect(parseKeystroke('→').key).toBe('right')
  })

  test('lowercases the key name', () => {
    expect(parseKeystroke('K').key).toBe('k')
  })
})

describe('parseChord', () => {
  test('parses multiple keystrokes', () => {
    const chord = parseChord('ctrl+k ctrl+s')
    expect(chord).toHaveLength(2)
    expect(chord[0]?.key).toBe('k')
    expect(chord[1]?.key).toBe('s')
  })

  test('a lone space is the space key, not a separator', () => {
    expect(parseChord(' ')).toEqual([
      { key: ' ', ctrl: false, alt: false, shift: false, meta: false, super: false },
    ])
  })
})

describe('keystrokeToString', () => {
  test('renders modifiers in a fixed order', () => {
    expect(keystrokeToString(parseKeystroke('shift+ctrl+alt+k'))).toBe(
      'ctrl+alt+shift+k',
    )
  })

  test('uses readable key names', () => {
    expect(keystrokeToString(parseKeystroke('esc'))).toBe('Esc')
    expect(keystrokeToString(parseKeystroke('return'))).toBe('Enter')
    expect(keystrokeToString(parseKeystroke('space'))).toBe('Space')
    expect(keystrokeToString(parseKeystroke('↑'))).toBe('↑')
  })
})

describe('keystrokeToDisplayString', () => {
  test('uses opt and cmd on macOS', () => {
    expect(keystrokeToDisplayString(parseKeystroke('alt+k'), 'macos')).toBe('opt+k')
    expect(keystrokeToDisplayString(parseKeystroke('cmd+k'), 'macos')).toBe('cmd+k')
  })

  test('uses alt and super elsewhere', () => {
    expect(keystrokeToDisplayString(parseKeystroke('alt+k'), 'linux')).toBe('alt+k')
    expect(keystrokeToDisplayString(parseKeystroke('cmd+k'), 'windows')).toBe('super+k')
  })

  test('shows meta as alt outside macOS', () => {
    expect(keystrokeToDisplayString(parseKeystroke('meta+k'), 'linux')).toBe('alt+k')
  })
})

describe('chordToString / chordToDisplayString', () => {
  test('joins the keystrokes with a space', () => {
    expect(chordToString(parseChord('ctrl+k ctrl+s'))).toBe('ctrl+k ctrl+s')
  })

  test('applies the platform display names', () => {
    expect(chordToDisplayString(parseChord('alt+k alt+s'), 'macos')).toBe(
      'opt+k opt+s',
    )
  })
})

describe('parseBindings', () => {
  test('flattens the binding blocks', () => {
    const bindings = parseBindings([
      {
        context: 'terminal',
        bindings: { 'ctrl+k': 'clear', 'ctrl+s': 'save' },
      },
    ])
    expect(bindings).toHaveLength(2)
    expect(bindings[0]?.action).toBe('clear')
    expect(bindings[0]?.context).toBe('terminal')
  })
})
