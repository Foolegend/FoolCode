/**
 * Git remote parsing (src/utils/detectRepository.ts).
 */
import { describe, expect, test } from 'bun:test'

import {
  parseGitHubRepository,
  parseGitRemote,
} from 'src/utils/detectRepository.js'

describe('parseGitRemote', () => {
  test('parses an SSH remote', () => {
    expect(parseGitRemote('git@github.com:owner/repo.git')).toEqual({
      host: 'github.com',
      owner: 'owner',
      name: 'repo',
    })
  })

  test('parses an HTTPS remote', () => {
    expect(parseGitRemote('https://github.com/owner/repo.git')).toEqual({
      host: 'github.com',
      owner: 'owner',
      name: 'repo',
    })
  })

  test('keeps the port for HTTPS', () => {
    expect(parseGitRemote('https://ghe.corp.com:8443/owner/repo.git')).toEqual({
      host: 'ghe.corp.com:8443',
      owner: 'owner',
      name: 'repo',
    })
  })

  test('drops the port for SSH and git protocols', () => {
    expect(parseGitRemote('ssh://git@ghe.corp.com:2222/owner/repo.git')).toEqual({
      host: 'ghe.corp.com',
      owner: 'owner',
      name: 'repo',
    })
  })

  test('rejects a host without a real TLD', () => {
    expect(parseGitRemote('git@github.com-work:owner/repo.git')).toBeNull()
    expect(parseGitRemote('git@localhost:owner/repo.git')).toBeNull()
  })

  test('rejects a string that is not a remote', () => {
    expect(parseGitRemote('not a remote')).toBeNull()
    expect(parseGitRemote('')).toBeNull()
  })
})

describe('parseGitHubRepository', () => {
  test('returns owner/repo for a github.com remote', () => {
    expect(parseGitHubRepository('git@github.com:owner/repo.git')).toBe('owner/repo')
    expect(parseGitHubRepository('https://github.com/owner/repo')).toBe(
      'owner/repo',
    )
  })

  test('returns null for another host', () => {
    expect(parseGitHubRepository('git@ghe.corp.com:owner/repo.git')).toBeNull()
  })

  test('accepts an owner/repo string', () => {
    expect(parseGitHubRepository('owner/repo')).toBe('owner/repo')
    expect(parseGitHubRepository('owner/repo.git')).toBe('owner/repo')
  })

  test('rejects a path with more than two segments', () => {
    expect(parseGitHubRepository('owner/repo/extra')).toBeNull()
  })
})
