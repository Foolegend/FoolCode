/**
 * Effort levels (src/utils/effort.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  convertEffortValueToLevel,
  EFFORT_LEVELS,
  getEffortEnvOverride,
  getEffortLevelDescription,
  getEffortSuffix,
  getEffortValueDescription,
  isEffortLevel,
  isValidNumericEffort,
  modelSupportsEffort,
  modelSupportsMaxEffort,
  parseEffortValue,
  resolveAppliedEffort,
  resolvePickerEffortPersistence,
  toPersistableEffort,
} from 'src/utils/effort.js'

describe('isEffortLevel / parseEffortValue', () => {
  test('accepts the known levels', () => {
    for (const level of EFFORT_LEVELS) {
      expect(isEffortLevel(level)).toBe(true)
    }
    expect(isEffortLevel('xhigh')).toBe(false)
  })

  test('parses a level case-insensitively', () => {
    expect(parseEffortValue('high')).toBe('high')
    expect(parseEffortValue('HIGH')).toBe('high')
  })

  test('parses a numeric effort', () => {
    expect(parseEffortValue(7)).toBe(7)
    expect(parseEffortValue('7')).toBe(7)
  })

  test('rejects empty and unknown values', () => {
    expect(parseEffortValue(undefined)).toBeUndefined()
    expect(parseEffortValue(null)).toBeUndefined()
    expect(parseEffortValue('')).toBeUndefined()
    expect(parseEffortValue('nope')).toBeUndefined()
  })

  test('truncates a fractional numeric value', () => {
    // parseEffortValue falls back to parseInt, so 1.5 becomes 1.
    expect(parseEffortValue(1.5)).toBe(1)
  })
})

describe('isValidNumericEffort', () => {
  test('only accepts integers', () => {
    expect(isValidNumericEffort(0)).toBe(true)
    expect(isValidNumericEffort(100)).toBe(true)
    expect(isValidNumericEffort(1.5)).toBe(false)
  })
})

describe('convertEffortValueToLevel', () => {
  test('keeps a known level', () => {
    expect(convertEffortValueToLevel('low')).toBe('low')
    expect(convertEffortValueToLevel('max')).toBe('max')
  })

  test('falls back to high for an unknown level', () => {
    expect(convertEffortValueToLevel('xhigh' as never)).toBe('high')
  })

  test('falls back to high for a numeric value outside the internal build', () => {
    expect(convertEffortValueToLevel(50)).toBe('high')
  })
})

describe('toPersistableEffort', () => {
  test('persists the ordinary levels', () => {
    expect(toPersistableEffort('low')).toBe('low')
    expect(toPersistableEffort('medium')).toBe('medium')
    expect(toPersistableEffort('high')).toBe('high')
  })

  test('does not persist max outside the internal build', () => {
    expect(toPersistableEffort('max')).toBeUndefined()
  })

  test('does not persist a numeric value', () => {
    expect(toPersistableEffort(50)).toBeUndefined()
  })
})

describe('resolvePickerEffortPersistence', () => {
  test('persists an explicit prior choice', () => {
    expect(resolvePickerEffortPersistence('medium', 'medium', 'medium', false)).toBe(
      'medium',
    )
  })

  test('persists a value that differs from the model default', () => {
    expect(resolvePickerEffortPersistence('high', 'medium', undefined, false)).toBe(
      'high',
    )
  })

  test('does not persist a value that just follows the model default', () => {
    expect(resolvePickerEffortPersistence('medium', 'medium', undefined, false)).toBe(
      undefined,
    )
  })

  test('persists a value the user toggled in the picker', () => {
    expect(resolvePickerEffortPersistence('medium', 'medium', undefined, true)).toBe(
      'medium',
    )
  })
})

describe('getEffortEnvOverride', () => {
  const saved = process.env.FOOL_CODE_EFFORT_LEVEL

  beforeEach(() => {
    delete process.env.FOOL_CODE_EFFORT_LEVEL
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.FOOL_CODE_EFFORT_LEVEL
    else process.env.FOOL_CODE_EFFORT_LEVEL = saved
  })

  test('is undefined when the variable is unset', () => {
    expect(getEffortEnvOverride()).toBeUndefined()
  })

  test('parses the level', () => {
    process.env.FOOL_CODE_EFFORT_LEVEL = 'high'
    expect(getEffortEnvOverride()).toBe('high')
  })

  test('unset and auto mean "no effort parameter"', () => {
    process.env.FOOL_CODE_EFFORT_LEVEL = 'unset'
    expect(getEffortEnvOverride()).toBeNull()
    process.env.FOOL_CODE_EFFORT_LEVEL = 'auto'
    expect(getEffortEnvOverride()).toBeNull()
  })
})

describe('resolveAppliedEffort', () => {
  const saved = process.env.FOOL_CODE_EFFORT_LEVEL

  beforeEach(() => {
    delete process.env.FOOL_CODE_EFFORT_LEVEL
  })

  afterEach(() => {
    if (saved === undefined) delete process.env.FOOL_CODE_EFFORT_LEVEL
    else process.env.FOOL_CODE_EFFORT_LEVEL = saved
  })

  test('the env override wins over the app state', () => {
    process.env.FOOL_CODE_EFFORT_LEVEL = 'high'
    expect(resolveAppliedEffort('claude-opus-4-6', 'low')).toBe('high')
  })

  test('unset disables the effort parameter entirely', () => {
    process.env.FOOL_CODE_EFFORT_LEVEL = 'unset'
    expect(resolveAppliedEffort('claude-opus-4-6', 'high')).toBeUndefined()
  })

  test('max is downgraded for models that reject it', () => {
    process.env.FOOL_CODE_EFFORT_LEVEL = 'max'
    expect(resolveAppliedEffort('claude-opus-4-6', undefined)).toBe('max')
    expect(resolveAppliedEffort('claude-sonnet-4-6', undefined)).toBe('high')
  })
})

describe('model support', () => {
  test('knows which models accept an effort parameter', () => {
    expect(modelSupportsEffort('claude-opus-4-6')).toBe(true)
    expect(modelSupportsEffort('claude-sonnet-4-6')).toBe(true)
    expect(modelSupportsEffort('claude-haiku-4-5')).toBe(false)
  })

  test('max is Opus 4.6 only', () => {
    expect(modelSupportsMaxEffort('claude-opus-4-6')).toBe(true)
    expect(modelSupportsMaxEffort('claude-sonnet-4-6')).toBe(false)
  })
})

describe('descriptions', () => {
  test('describes every level', () => {
    for (const level of EFFORT_LEVELS) {
      expect(getEffortLevelDescription(level).length).toBeGreaterThan(0)
    }
  })

  test('describes a value', () => {
    expect(getEffortValueDescription('high')).toBe(
      getEffortLevelDescription('high'),
    )
  })
})

describe('getEffortSuffix', () => {
  test('is empty without an explicit value', () => {
    expect(getEffortSuffix('claude-opus-4-6', undefined)).toBe('')
  })

  test('names the level', () => {
    expect(getEffortSuffix('claude-opus-4-6', 'high')).toBe(' with high effort')
  })
})
