import { describe, expect, it } from 'vitest'
import {
  EXIT_IP_EHENTAI_TARGET,
  EXIT_IP_GENERIC_TARGET,
  EXIT_IP_HANIME1_TARGET,
  normalizeExitIpTarget
} from '../../shared/exitIp'
import { buildExitIpInspectResult, classifyExitIpError, classifyExitIpResponse } from './probe'

const target = EXIT_IP_EHENTAI_TARGET

describe('classifyExitIpResponse', () => {
  it('classifies the e-hentai ban page (HTTP 200) as banned before ok', () => {
    const body =
      'This IP address has been temporarily banned due to an excessive request rate. ' +
      'The ban expires in 7 hours and 37 minutes. e-hentai'
    const result = classifyExitIpResponse(target, 200, { 'content-type': 'text/html' }, body)
    expect(result.state).toBe('banned')
    expect(result.ok).toBe(false)
    expect(result.status).toBe(200)
    expect(result.error).toBe('IP rate-limited')
    expect(result.detail).toContain('The ban expires in 7 hours and 37 minutes')
  })

  it('classifies Cloudflare challenges and 403/429 as blocked', () => {
    expect(classifyExitIpResponse(target, 403, {}, 'forbidden')).toMatchObject({
      state: 'blocked',
      ok: false
    })
    expect(
      classifyExitIpResponse(target, 429, { server: 'cloudflare' }, 'slow down')
    ).toMatchObject({ state: 'blocked', error: 'Cloudflare challenge' })
    expect(classifyExitIpResponse(target, 503, { Server: 'cloudflare' }, 'error')).toMatchObject({
      state: 'blocked',
      error: 'Cloudflare challenge'
    })
    expect(
      classifyExitIpResponse(target, 200, { 'cf-mitigated': 'challenge' }, 'checking')
    ).toMatchObject({ state: 'blocked' })
    expect(
      classifyExitIpResponse(target, 200, {}, '<title>Just a moment...</title>')
    ).toMatchObject({ state: 'blocked', error: 'Cloudflare challenge' })
  })

  it('classifies normal pages as ok', () => {
    const result = classifyExitIpResponse(
      target,
      200,
      { server: 'cloudflare' },
      '<html><title>E-Hentai Galleries</title></html>'
    )
    expect(result).toMatchObject({ state: 'ok', ok: true, error: '' })
  })

  it('classifies unexpected responses as failed', () => {
    expect(classifyExitIpResponse(target, 200, {}, '<html>other site</html>')).toMatchObject({
      state: 'failed',
      error: 'HTTP 200'
    })
    expect(classifyExitIpResponse(target, null, {}, '')).toMatchObject({
      state: 'failed',
      error: 'Unexpected response'
    })
    expect(classifyExitIpResponse(target, 500, {}, 'oops')).toMatchObject({
      state: 'failed',
      error: 'HTTP 500'
    })
  })

  it('supports custom targets', () => {
    const custom = {
      id: 'custom',
      name: 'example',
      url: 'https://example.org/',
      bannedKeywords: ['quota exceeded'],
      okKeywords: ['all good'],
      blockedKeywords: ['captcha'],
      okStatuses: [],
      followRedirects: true,
      cfChallengeDetection: true
    }
    expect(classifyExitIpResponse(custom, 200, {}, 'quota exceeded')).toMatchObject({
      state: 'banned'
    })
    expect(classifyExitIpResponse(custom, 200, {}, 'all good')).toMatchObject({ state: 'ok' })
  })
})

describe('classifyExitIpResponse: multi-site presets and Cloudflare challenges', () => {
  const hanime = EXIT_IP_HANIME1_TARGET

  it('classifies the real hanime1 Cloudflare challenge response as blocked', () => {
    const body =
      '<html><head><title>Just a moment...</title></head><body>' +
      'hanime1 <script src="/cdn-cgi/challenge-platform/x.js"></script>__cf_chl_opt</body></html>'
    const result = classifyExitIpResponse(
      hanime,
      403,
      { server: 'cloudflare', 'cf-mitigated': 'challenge', 'cf-ray': 'a709bb52394d6d3b-SIN' },
      body
    )
    expect(result).toMatchObject({ state: 'blocked', ok: false, error: 'Cloudflare challenge' })
  })

  it('classifies a 200 Cloudflare challenge page as blocked before ok keywords', () => {
    const result = classifyExitIpResponse(
      hanime,
      200,
      { server: 'cloudflare' },
      '<title>Just a moment...</title> hanime1'
    )
    expect(result.state).toBe('blocked')
  })

  it('classifies the normal hanime1 page as ok', () => {
    const result = classifyExitIpResponse(
      hanime,
      200,
      { server: 'cloudflare', 'cf-ray': 'abc' },
      '<html><head><title>Hanime1.me</title></head><body>hanime1</body></html>'
    )
    expect(result).toMatchObject({ state: 'ok', ok: true, error: '' })
  })

  it('recognises common Cloudflare challenge markers on any target', () => {
    const markers = [
      'Attention Required! | Cloudflare',
      'Checking your browser before accessing',
      'Please verify you are human',
      'cf-chl-bypass',
      'challenge-platform',
      '__cf_chl_tk'
    ]
    for (const marker of markers) {
      expect(
        classifyExitIpResponse(EXIT_IP_GENERIC_TARGET, 200, {}, `<html>${marker}</html>`).state
      ).toBe('blocked')
    }
  })

  it('does not misjudge normal Cloudflare sites that only send cf-ray/server headers', () => {
    expect(
      classifyExitIpResponse(
        EXIT_IP_GENERIC_TARGET,
        200,
        { server: 'cloudflare', 'cf-ray': '8a1b2c3d4e5f-SIN', 'cf-mitigated': '' },
        '<html><body>normal cloudflare site</body></html>'
      )
    ).toMatchObject({ state: 'ok', ok: true })
    expect(
      classifyExitIpResponse(target, 200, { server: 'cloudflare', 'cf-ray': 'abc' }, 'e-hentai')
    ).toMatchObject({ state: 'ok', ok: true })
  })

  it('respects the cfChallengeDetection switch for custom targets', () => {
    const custom = normalizeExitIpTarget({
      url: 'https://example.org/',
      okKeywords: ['hello'],
      bannedKeywords: [],
      blockedKeywords: [],
      cfChallengeDetection: false
    })
    expect(classifyExitIpResponse(custom, 200, {}, 'hello Just a moment')).toMatchObject({
      state: 'ok'
    })
    expect(
      classifyExitIpResponse(custom, 200, { 'cf-mitigated': 'challenge' }, 'hello')
    ).toMatchObject({ state: 'ok' })
    const enabled = normalizeExitIpTarget({
      url: 'https://example.org/',
      okKeywords: ['hello'],
      bannedKeywords: [],
      blockedKeywords: []
    })
    expect(classifyExitIpResponse(enabled, 200, {}, 'hello Just a moment')).toMatchObject({
      state: 'blocked'
    })
    expect(
      classifyExitIpResponse(enabled, 200, { 'cf-mitigated': 'challenge' }, 'hello')
    ).toMatchObject({ state: 'blocked' })
  })

  it('supports generic targets that only check status codes', () => {
    const generic = EXIT_IP_GENERIC_TARGET
    expect(classifyExitIpResponse(generic, 200, {}, '')).toMatchObject({ state: 'ok', ok: true })
    expect(classifyExitIpResponse(generic, 204, {}, '')).toMatchObject({ state: 'ok' })
    expect(classifyExitIpResponse(generic, 404, {}, 'not found')).toMatchObject({
      state: 'failed',
      error: 'HTTP 404'
    })
    expect(classifyExitIpResponse(generic, 403, {}, '')).toMatchObject({ state: 'blocked' })
    expect(
      classifyExitIpResponse(
        { ...generic, bannedKeywords: ['rate limited'] },
        200,
        {},
        'rate limited'
      )
    ).toMatchObject({ state: 'banned' })
  })

  it('supports custom accepted status codes and keyword requirements', () => {
    const custom = normalizeExitIpTarget({
      url: 'https://example.org/health',
      okStatuses: [204],
      okKeywords: [],
      bannedKeywords: [],
      blockedKeywords: []
    })
    expect(classifyExitIpResponse(custom, 204, {}, '')).toMatchObject({ state: 'ok' })
    expect(classifyExitIpResponse(custom, 200, {}, 'ok')).toMatchObject({ state: 'failed' })
    const keyworded = normalizeExitIpTarget({
      url: 'https://example.org/health',
      okKeywords: ['healthy']
    })
    expect(classifyExitIpResponse(keyworded, 200, {}, 'service down')).toMatchObject({
      state: 'failed'
    })
  })

  it('does not treat 3xx as ok when redirects are not followed unless explicitly accepted', () => {
    const noFollow = normalizeExitIpTarget({
      url: 'https://example.org/',
      okKeywords: [],
      bannedKeywords: [],
      blockedKeywords: [],
      followRedirects: false
    })
    expect(classifyExitIpResponse(noFollow, 302, { location: '/login' }, '')).toMatchObject({
      state: 'failed'
    })
    expect(classifyExitIpResponse(noFollow, 200, {}, '')).toMatchObject({ state: 'ok' })
    const explicit = normalizeExitIpTarget({
      url: 'https://example.org/',
      okKeywords: [],
      bannedKeywords: [],
      blockedKeywords: [],
      okStatuses: [302],
      followRedirects: false
    })
    expect(classifyExitIpResponse(explicit, 302, {}, '')).toMatchObject({ state: 'ok' })
    const follow = normalizeExitIpTarget({
      url: 'https://example.org/',
      okKeywords: [],
      bannedKeywords: [],
      blockedKeywords: []
    })
    expect(classifyExitIpResponse(follow, 302, {}, '')).toMatchObject({ state: 'ok' })
  })

  it('keeps banned precedence over blocked and ok', () => {
    const custom = normalizeExitIpTarget({
      url: 'https://example.org/',
      bannedKeywords: ['quota exceeded'],
      okKeywords: ['example'],
      blockedKeywords: ['captcha']
    })
    expect(
      classifyExitIpResponse(custom, 200, { 'cf-mitigated': 'challenge' }, 'quota exceeded example')
    ).toMatchObject({ state: 'banned' })
  })
})

describe('buildExitIpInspectResult', () => {
  it('suggests keywords from the title, host and status for a normal HTML page', () => {
    const result = buildExitIpInspectResult({
      url: 'https://hanime1.me/',
      status: 200,
      headers: { server: 'cloudflare', 'cf-ray': 'abc' },
      body: '<html><head><title>Hanime1.me &amp; Friends</title></head><body>hello</body></html>',
      via: 'proxy',
      delayMs: 120
    })
    expect(result).toMatchObject({
      status: 200,
      title: 'Hanime1.me & Friends',
      server: 'cloudflare',
      blocked: false,
      error: ''
    })
    expect(result.keywords).toContain('hanime1')
    expect(result.keywords).toContain('friends')
    expect(result.suggested).toMatchObject({
      name: 'hanime1',
      url: 'https://hanime1.me/',
      followRedirects: true,
      cfChallengeDetection: true
    })
  })

  it('flags a Cloudflare challenge page and keeps only the host keyword', () => {
    const result = buildExitIpInspectResult({
      url: 'https://hanime1.me/',
      status: 403,
      headers: { server: 'cloudflare', 'cf-mitigated': 'challenge' },
      body: '<html><head><title>Just a moment...</title></head><body>hanime1</body></html>',
      via: 'proxy',
      delayMs: 80
    })
    expect(result.blocked).toBe(true)
    expect(result.blockedReason).toContain('cf-mitigated')
    expect(result.keywords).toEqual(['hanime1'])
    expect(result.suggested?.blockedKeywords).toEqual(['cf-mitigated'])
  })

  it('does not guess keywords for JSON/API responses', () => {
    const result = buildExitIpInspectResult({
      url: 'https://api.ipify.org?format=json',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ip":"1.2.3.4"}',
      via: 'direct',
      delayMs: 30
    })
    expect(result.keywords).toEqual([])
    expect(result.suggested?.okKeywords).toEqual([])
    expect(result.suggested?.name).toBe('ipify')
  })

  it('returns a clear error with a fallback suggestion when the request fails', () => {
    const result = buildExitIpInspectResult({
      url: 'https://example.org/',
      status: null,
      headers: undefined,
      body: '',
      via: 'direct',
      delayMs: 5,
      error: 'Timeout'
    })
    expect(result.error).toBe('Timeout')
    expect(result.status).toBeNull()
    expect(result.suggested?.url).toBe('https://example.org/')
  })
})

describe('classifyExitIpError', () => {
  it('classifies undici timeout errors as timeout', () => {
    const error = Object.assign(new Error('Headers Timeout Error'), {
      name: 'HeadersTimeoutError',
      code: 'UND_ERR_HEADERS_TIMEOUT'
    })
    expect(classifyExitIpError(error)).toEqual({ state: 'timeout', error: 'Timeout' })
    expect(classifyExitIpError(new Error('connect ETIMEDOUT 1.2.3.4:443'))).toEqual({
      state: 'timeout',
      error: 'Timeout'
    })
  })

  it('classifies other errors as failed with a readable message', () => {
    const error = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), {
      code: 'ECONNREFUSED'
    })
    const result = classifyExitIpError(error)
    expect(result.state).toBe('failed')
    expect(result.error).toContain('ECONNREFUSED')
  })
})
