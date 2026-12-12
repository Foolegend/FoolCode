/**
 * Plugin dependency resolution (src/utils/plugins/dependencyResolver.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  qualifyDependency,
  resolveDependencyClosure,
} from 'src/utils/plugins/dependencyResolver.js'

const lookupFor = (deps: Record<string, string[]>) => async (id: string) => {
  const dependencies = deps[id]
  return dependencies ? { dependencies } : null
}

describe('qualifyDependency', () => {
  test('keeps a fully-qualified dependency', () => {
    expect(qualifyDependency('dep@other', 'root@mk')).toBe('dep@other')
  })

  test('inherits the marketplace of the declaring plugin', () => {
    expect(qualifyDependency('dep', 'root@mk')).toBe('dep@mk')
  })

  test('leaves a bare dependency of a bare plugin alone', () => {
    expect(qualifyDependency('dep', 'root')).toBe('dep')
  })

  test('leaves a bare dependency of an inline plugin alone', () => {
    expect(qualifyDependency('dep', 'root@inline')).toBe('dep')
  })
})

describe('resolveDependencyClosure', () => {
  test('walks the transitive dependencies', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({
        'root@mk': ['a@mk'],
        'a@mk': ['b@mk'],
        'b@mk': [],
      }),
      new Set(),
    )
    // dependencies come first: the closure is in install order
    expect(result).toEqual({ ok: true, closure: ['b@mk', 'a@mk', 'root@mk'] })
  })

  test('skips an already-enabled dependency', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({ 'root@mk': ['a@mk'], 'a@mk': [] }),
      new Set(['a@mk']),
    )
    expect(result).toEqual({ ok: true, closure: ['root@mk'] })
  })

  test('always includes the root, even when already enabled', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({ 'root@mk': [] }),
      new Set(['root@mk']),
    )
    expect(result).toEqual({ ok: true, closure: ['root@mk'] })
  })

  test('detects a cycle', async () => {
    const result = await resolveDependencyClosure(
      'x@mk',
      lookupFor({ 'x@mk': ['y@mk'], 'y@mk': ['x@mk'] }),
      new Set(),
    )
    expect(result.ok).toBe(false)
    if (!('reason' in result)) throw new Error('expected a cycle')
    expect(result.reason).toBe('cycle')
  })

  test('reports a missing dependency', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({ 'root@mk': ['missing@mk'] }),
      new Set(),
    )
    expect(result.ok).toBe(false)
    if (!('reason' in result)) throw new Error('expected a missing dependency')
    expect(result.reason).toBe('not-found')
  })

  test('blocks a cross-marketplace dependency', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({ 'root@mk': ['dep@other'] }),
      new Set(),
    )
    expect(result.ok).toBe(false)
    if (!('reason' in result)) throw new Error('expected a cross-marketplace error')
    expect(result.reason).toBe('cross-marketplace')
  })

  test('allows a cross-marketplace dependency the root trusts', async () => {
    const result = await resolveDependencyClosure(
      'root@mk',
      lookupFor({ 'root@mk': ['dep@other'], 'dep@other': [] }),
      new Set(),
      new Set(['other']),
    )
    expect(result).toEqual({ ok: true, closure: ['dep@other', 'root@mk'] })
  })
})
