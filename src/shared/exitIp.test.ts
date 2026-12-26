import { describe, expect, it } from 'vitest'
import {
  EXIT_IP_DEFAULT_TIMEOUT_S,
  EXIT_IP_DEFAULT_WORKERS,
  EXIT_IP_EHENTAI_TARGET,
  clampExitIpTimeout,
  clampExitIpWorkers,
  normalizeExitIpTarget
} from './exitIp'

describe('normalizeExitIpTarget', () => {
  it('falls back to the e-hentai preset when nothing or an invalid url is given', () => {
    expect(normalizeExitIpTarget()).toEqual(EXIT_IP_EHENTAI_TARGET)
    expect(normalizeExitIpTarget({ url: 'ftp://example.com' })).toEqual(EXIT_IP_EHENTAI_TARGET)
    expect(normalizeExitIpTarget({ url: 'not a url' })).toEqual(EXIT_IP_EHENTAI_TARGET)
  })

  it('keeps the e-hentai preset when only the same url is provided', () => {
    expect(normalizeExitIpTarget({ url: 'https://e-hentai.org/' }).id).toBe('e-hentai')
  })

  it('normalizes a custom target and cleans keywords', () => {
    const target = normalizeExitIpTarget({
      url: 'https://example.org/status',
      bannedKeywords: ['  Blocked  ', 'blocked', '', 'x'.repeat(200)],
      okKeywords: ['OK']
    })
    expect(target.id).toBe('custom')
    expect(target.name).toBe('example.org')
    expect(target.url).toBe('https://example.org/status')
    expect(target.bannedKeywords).toEqual(['blocked'])
    expect(target.okKeywords).toEqual(['ok'])
    expect(target.blockedKeywords).toEqual(EXIT_IP_EHENTAI_TARGET.blockedKeywords)
  })

  it('falls back to the hostname-derived keyword when ok keywords are empty', () => {
    const target = normalizeExitIpTarget({ url: 'https://status.example.net/' })
    expect(target.okKeywords).toEqual(['example'])
    expect(target.bannedKeywords).toEqual(EXIT_IP_EHENTAI_TARGET.bannedKeywords)
  })
})

describe('clamp helpers', () => {
  it('clamps timeout and workers', () => {
    expect(clampExitIpTimeout(undefined)).toBe(EXIT_IP_DEFAULT_TIMEOUT_S)
    expect(clampExitIpTimeout(1)).toBe(3)
    expect(clampExitIpTimeout(999)).toBe(30)
    expect(clampExitIpTimeout('12')).toBe(12)
    expect(clampExitIpWorkers(undefined)).toBe(EXIT_IP_DEFAULT_WORKERS)
    expect(clampExitIpWorkers(0)).toBe(1)
    expect(clampExitIpWorkers(99)).toBe(16)
  })
})
