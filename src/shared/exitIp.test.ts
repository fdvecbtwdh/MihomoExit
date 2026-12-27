import { describe, expect, it } from 'vitest'
import {
  EXIT_IP_CF_CHALLENGE_KEYWORDS,
  EXIT_IP_DEFAULT_INTERVAL_MINUTES,
  EXIT_IP_DEFAULT_TIMEOUT_S,
  EXIT_IP_DEFAULT_WORKERS,
  EXIT_IP_EHENTAI_TARGET,
  EXIT_IP_GENERIC_TARGET,
  EXIT_IP_HANIME1_TARGET,
  clampExitIpIntervalMinutes,
  clampExitIpTimeout,
  clampExitIpWorkers,
  cloneExitIpTarget,
  detectExitIpCloudflareChallenge,
  normalizeExitIpOkStatuses,
  normalizeExitIpPresetInput,
  normalizeExitIpTarget,
  parseExitIpProbeTarget
} from './exitIp'

describe('normalizeExitIpTarget', () => {
  it('falls back to the e-hentai preset when nothing or an invalid url is given', () => {
    expect(normalizeExitIpTarget()).toEqual(EXIT_IP_EHENTAI_TARGET)
    expect(normalizeExitIpTarget({ url: 'ftp://example.com' })).toEqual(EXIT_IP_EHENTAI_TARGET)
    expect(normalizeExitIpTarget({ url: 'not a url' })).toEqual(EXIT_IP_EHENTAI_TARGET)
  })

  it('keeps the e-hentai preset when only the same url is provided', () => {
    expect(normalizeExitIpTarget({ url: 'https://e-hentai.org/' }).id).toBe('e-hentai')
    expect(normalizeExitIpTarget({ id: 'e-hentai' })).toEqual(EXIT_IP_EHENTAI_TARGET)
  })

  it('resolves the hanime1 preset by id or url', () => {
    expect(normalizeExitIpTarget({ id: 'hanime1' })).toEqual(EXIT_IP_HANIME1_TARGET)
    expect(normalizeExitIpTarget({ url: 'https://hanime1.me/' })).toEqual(EXIT_IP_HANIME1_TARGET)
  })

  it('builds a generic target that does not require ok keywords', () => {
    const target = normalizeExitIpTarget({ id: 'generic' })
    expect(target.id).toBe('generic')
    expect(target.url).toBe(EXIT_IP_GENERIC_TARGET.url)
    expect(target.okKeywords).toEqual([])
    expect(target.okStatuses).toEqual([])
    expect(target.followRedirects).toBe(true)
    expect(target.cfChallengeDetection).toBe(true)
    const custom = normalizeExitIpTarget({
      id: 'generic',
      url: 'https://example.org/health',
      okKeywords: [' OK '],
      okStatuses: [200, 204, 200, 999],
      followRedirects: false,
      cfChallengeDetection: false
    })
    expect(custom.url).toBe('https://example.org/health')
    expect(custom.okKeywords).toEqual(['ok'])
    expect(custom.okStatuses).toEqual([200, 204])
    expect(custom.followRedirects).toBe(false)
    expect(custom.cfChallengeDetection).toBe(false)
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
    expect(target.okStatuses).toEqual([])
    expect(target.followRedirects).toBe(true)
    expect(target.cfChallengeDetection).toBe(true)
  })

  it('falls back to the hostname-derived keyword when ok keywords are omitted', () => {
    const target = normalizeExitIpTarget({ url: 'https://status.example.net/' })
    expect(target.okKeywords).toEqual(['example'])
    expect(target.bannedKeywords).toEqual(EXIT_IP_EHENTAI_TARGET.bannedKeywords)
  })

  it('keeps explicitly empty keyword lists for custom targets', () => {
    const target = normalizeExitIpTarget({
      url: 'https://api.ipify.org?format=json',
      okKeywords: [],
      bannedKeywords: [],
      blockedKeywords: [],
      okStatuses: [200],
      followRedirects: false,
      cfChallengeDetection: false
    })
    expect(target.okKeywords).toEqual([])
    expect(target.bannedKeywords).toEqual([])
    expect(target.blockedKeywords).toEqual([])
    expect(target.okStatuses).toEqual([200])
    expect(target.followRedirects).toBe(false)
    expect(target.cfChallengeDetection).toBe(false)
  })
})

describe('parseExitIpProbeTarget / presets / cloudflare helpers', () => {
  it('round-trips stored probe targets and rejects invalid ones', () => {
    expect(parseExitIpProbeTarget(null)).toBeUndefined()
    expect(parseExitIpProbeTarget({ url: 'bad' })).toBeUndefined()
    expect(parseExitIpProbeTarget(EXIT_IP_EHENTAI_TARGET)).toEqual(EXIT_IP_EHENTAI_TARGET)
    expect(parseExitIpProbeTarget(EXIT_IP_HANIME1_TARGET)).toEqual(EXIT_IP_HANIME1_TARGET)
    const stored = parseExitIpProbeTarget({
      id: 'custom',
      name: 'my site',
      url: 'https://example.org/status',
      okKeywords: ['All Good'],
      bannedKeywords: ['Quota Exceeded'],
      blockedKeywords: ['Captcha'],
      okStatuses: [200, 204],
      followRedirects: false,
      cfChallengeDetection: false
    })
    expect(stored).toMatchObject({
      id: 'custom',
      name: 'my site',
      url: 'https://example.org/status',
      okKeywords: ['all good'],
      bannedKeywords: ['quota exceeded'],
      blockedKeywords: ['captcha'],
      okStatuses: [200, 204],
      followRedirects: false,
      cfChallengeDetection: false
    })
  })

  it('normalizes preset input and rejects missing names or invalid urls', () => {
    expect(() => normalizeExitIpPresetInput({ name: '', url: 'https://a.com' })).toThrow()
    expect(() => normalizeExitIpPresetInput({ name: 'x', url: 'ftp://a.com' })).toThrow()
    const preset = normalizeExitIpPresetInput({
      name: '  My Preset  ',
      url: 'https://example.org/status',
      bannedKeywords: ['Blocked'],
      okKeywords: ['Ready'],
      blockedKeywords: ['Captcha'],
      okStatuses: [200, '204' as unknown as number, 999],
      followRedirects: false,
      cfChallengeDetection: false
    })
    expect(preset).toEqual({
      name: 'My Preset',
      url: 'https://example.org/status',
      bannedKeywords: ['blocked'],
      okKeywords: ['ready'],
      blockedKeywords: ['captcha'],
      okStatuses: [200, 204],
      followRedirects: false,
      cfChallengeDetection: false
    })
  })

  it('detects cloudflare challenges without misjudging cf-ray', () => {
    expect(detectExitIpCloudflareChallenge({ status: 200, body: 'ok' }).detected).toBe(false)
    expect(
      detectExitIpCloudflareChallenge({ status: 200, server: 'cloudflare', body: 'ok' }).detected
    ).toBe(false)
    expect(
      detectExitIpCloudflareChallenge({
        status: 200,
        cfMitigated: 'challenge',
        body: 'ok'
      })
    ).toMatchObject({ detected: true, reason: 'cf-mitigated: challenge' })
    expect(
      detectExitIpCloudflareChallenge({ status: 503, server: 'cloudflare', body: '' }).detected
    ).toBe(true)
    for (const keyword of EXIT_IP_CF_CHALLENGE_KEYWORDS) {
      expect(
        detectExitIpCloudflareChallenge({ status: 200, body: `<html>${keyword}</html>` }).detected
      ).toBe(true)
    }
    expect(
      detectExitIpCloudflareChallenge({ status: 403, body: 'Just a moment', enabled: false })
        .detected
    ).toBe(false)
  })

  it('clones targets without sharing arrays', () => {
    const clone = cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
    clone.okKeywords.push('mutated')
    expect(EXIT_IP_EHENTAI_TARGET.okKeywords).not.toContain('mutated')
  })

  it('normalizes ok status lists', () => {
    expect(normalizeExitIpOkStatuses(undefined)).toEqual([])
    expect(normalizeExitIpOkStatuses([200, 200, '204', 99, 600, 'x'])).toEqual([200, 204])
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

  it('clamps the patrol interval to 1-60 minutes', () => {
    expect(clampExitIpIntervalMinutes(undefined)).toBe(EXIT_IP_DEFAULT_INTERVAL_MINUTES)
    expect(clampExitIpIntervalMinutes(0)).toBe(1)
    expect(clampExitIpIntervalMinutes(-5)).toBe(1)
    expect(clampExitIpIntervalMinutes(61)).toBe(60)
    expect(clampExitIpIntervalMinutes('15')).toBe(15)
    expect(clampExitIpIntervalMinutes('nope')).toBe(EXIT_IP_DEFAULT_INTERVAL_MINUTES)
  })
})
