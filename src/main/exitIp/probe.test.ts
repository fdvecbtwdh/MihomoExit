import { describe, expect, it } from 'vitest'
import { EXIT_IP_EHENTAI_TARGET } from '../../shared/exitIp'
import { classifyExitIpError, classifyExitIpResponse } from './probe'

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
      blockedKeywords: ['captcha']
    }
    expect(classifyExitIpResponse(custom, 200, {}, 'quota exceeded')).toMatchObject({
      state: 'banned'
    })
    expect(classifyExitIpResponse(custom, 200, {}, 'all good')).toMatchObject({ state: 'ok' })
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
