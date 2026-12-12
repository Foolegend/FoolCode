/**
 * Environment helpers (src/utils/envUtils.ts).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import {
  getAWSRegion,
  getDefaultVertexRegion,
  getVertexRegionForModel,
  hasNodeOption,
  isBareMode,
  isEnvDefinedFalsy,
  isEnvTruthy,
  parseEnvVars,
  shouldMaintainProjectWorkingDir,
} from 'src/utils/envUtils.js'

describe('isEnvTruthy', () => {
  test('accepts the truthy spellings', () => {
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on', ' on ']) {
      expect(isEnvTruthy(value)).toBe(true)
    }
  })

  test('rejects everything else', () => {
    for (const value of ['0', 'false', 'no', 'off', '', 'maybe']) {
      expect(isEnvTruthy(value)).toBe(false)
    }
    expect(isEnvTruthy(undefined)).toBe(false)
  })

  test('passes booleans through', () => {
    expect(isEnvTruthy(true)).toBe(true)
    expect(isEnvTruthy(false)).toBe(false)
  })
})

describe('isEnvDefinedFalsy', () => {
  test('accepts the falsy spellings', () => {
    for (const value of ['0', 'false', 'no', 'off']) {
      expect(isEnvDefinedFalsy(value)).toBe(true)
    }
  })

  test('an unset variable is not defined-falsy', () => {
    expect(isEnvDefinedFalsy(undefined)).toBe(false)
    expect(isEnvDefinedFalsy('')).toBe(false)
  })
})

describe('parseEnvVars', () => {
  test('parses KEY=VALUE pairs', () => {
    expect(parseEnvVars(['FOO=bar', 'BAZ=qux'])).toEqual({
      FOO: 'bar',
      BAZ: 'qux',
    })
  })

  test('keeps equals signs inside the value', () => {
    expect(parseEnvVars(['FOO=a=b'])).toEqual({ FOO: 'a=b' })
  })

  test('returns an empty object without arguments', () => {
    expect(parseEnvVars(undefined)).toEqual({})
  })

  test('throws on a malformed entry', () => {
    expect(() => parseEnvVars(['FOO'])).toThrow(/Invalid environment variable format/)
    expect(() => parseEnvVars(['=bar'])).toThrow()
  })
})

describe('hasNodeOption', () => {
  const saved = process.env.NODE_OPTIONS

  afterEach(() => {
    if (saved === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = saved
  })

  test('matches a flag exactly', () => {
    process.env.NODE_OPTIONS = '--max-old-space-size=4096 --experimental-strip-types'
    expect(hasNodeOption('--experimental-strip-types')).toBe(true)
    expect(hasNodeOption('--experimental')).toBe(false)
  })

  test('is false when NODE_OPTIONS is unset', () => {
    delete process.env.NODE_OPTIONS
    expect(hasNodeOption('--experimental-strip-types')).toBe(false)
  })
})

describe('region helpers', () => {
  const saved = { ...process.env }

  beforeEach(() => {
    process.env = { ...saved }
    delete process.env.AWS_REGION
    delete process.env.AWS_DEFAULT_REGION
    delete process.env.CLOUD_ML_REGION
  })

  afterEach(() => {
    process.env = { ...saved }
  })

  test('falls back to us-east-1', () => {
    expect(getAWSRegion()).toBe('us-east-1')
  })

  test('prefers AWS_REGION over AWS_DEFAULT_REGION', () => {
    process.env.AWS_REGION = 'eu-west-1'
    process.env.AWS_DEFAULT_REGION = 'us-west-2'
    expect(getAWSRegion()).toBe('eu-west-1')
  })

  test('uses the default Vertex region', () => {
    expect(getDefaultVertexRegion()).toBe('us-east5')
    process.env.CLOUD_ML_REGION = 'europe-west1'
    expect(getDefaultVertexRegion()).toBe('europe-west1')
  })

  test('maps a model to its Vertex region override', () => {
    process.env.VERTEX_REGION_CLAUDE_4_1_OPUS = 'us-central1'
    expect(getVertexRegionForModel('claude-opus-4-1')).toBe('us-central1')
  })

  test('falls back to the default region for an unknown model', () => {
    expect(getVertexRegionForModel('some-other-model')).toBe('us-east5')
    expect(getVertexRegionForModel(undefined)).toBe('us-east5')
  })
})

describe('isBareMode', () => {
  const savedArgv = [...process.argv]

  afterEach(() => {
    process.argv = savedArgv
    delete process.env.FOOL_CODE_SIMPLE
  })

  test('is false by default', () => {
    expect(isBareMode()).toBe(false)
  })

  test('honors the env var', () => {
    process.env.FOOL_CODE_SIMPLE = '1'
    expect(isBareMode()).toBe(true)
  })

  test('honors the --bare flag', () => {
    process.argv = [...savedArgv, '--bare']
    expect(isBareMode()).toBe(true)
  })
})

describe('shouldMaintainProjectWorkingDir', () => {
  const saved = process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR

  afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR
    else process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = saved
  })

  test('is false unless the variable is truthy', () => {
    delete process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR
    expect(shouldMaintainProjectWorkingDir()).toBe(false)
    process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = 'true'
    expect(shouldMaintainProjectWorkingDir()).toBe(true)
  })
})
