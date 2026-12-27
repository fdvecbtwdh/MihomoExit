import { describe, expect, it } from 'vitest'
import type { ExitIpProbeResult, ExitIpProbeState } from './exitIp'
import {
  decideExitIpPatrol,
  isExitIpResultUsable,
  rankUsableExitIps,
  selectBestExitIp
} from './exitIpAuto'

function result(
  state: ExitIpProbeState,
  delayMs: number | null,
  extra: Partial<ExitIpProbeResult> = {}
): ExitIpProbeResult {
  return {
    state,
    ok: state === 'ok',
    status: state === 'ok' ? 200 : null,
    delayMs,
    error: '',
    detail: '',
    egressIp: '',
    egressOk: false,
    ...extra
  }
}

function usable(delayMs: number, ip = ''): ExitIpProbeResult {
  return result('ok', delayMs, { egressIp: ip, egressOk: true })
}

describe('selectBestExitIp / rankUsableExitIps', () => {
  it('picks the lowest latency usable (ok + egress verified) candidate', () => {
    const results: Record<string, ExitIpProbeResult> = {
      '1.1.1.1': result('ok', 50, { egressOk: false }),
      '2.2.2.2': usable(300, '2.2.2.2'),
      '3.3.3.3': result('banned', 10, { egressOk: true }),
      '4.4.4.4': result('blocked', 20, { egressOk: true }),
      '5.5.5.5': result('timeout', null, { egressOk: true }),
      '6.6.6.6': result('ok', null, { egressOk: true }),
      '7.7.7.7': usable(120, '7.7.7.7'),
      '8.8.8.8': result('failed', 5, { egressOk: true })
    }
    expect(selectBestExitIp(results)).toMatchObject({ ip: '7.7.7.7', delayMs: 120 })
    expect(rankUsableExitIps(results).map((item) => item.ip)).toEqual(['7.7.7.7', '2.2.2.2'])
  })

  it('sorts ties by ip and supports excluding ips', () => {
    const results: Record<string, ExitIpProbeResult> = {
      '9.9.9.9': usable(100, '9.9.9.9'),
      '1.1.1.1': usable(100, '1.1.1.1'),
      '5.5.5.5': usable(80, '5.5.5.5')
    }
    expect(rankUsableExitIps(results).map((item) => item.ip)).toEqual([
      '5.5.5.5',
      '1.1.1.1',
      '9.9.9.9'
    ])
    expect(selectBestExitIp(results, { excludeIps: ['5.5.5.5'] })?.ip).toBe('1.1.1.1')
    expect(selectBestExitIp({}, {})).toBeNull()
  })

  it('treats only ok + egressOk as usable', () => {
    expect(isExitIpResultUsable(usable(10, '1.1.1.1'))).toBe(true)
    expect(isExitIpResultUsable(result('ok', 10, { ok: false, egressOk: true }))).toBe(false)
    expect(isExitIpResultUsable(result('ok', 10, { ok: true, egressOk: false }))).toBe(false)
    expect(isExitIpResultUsable(null)).toBe(false)
  })
})

describe('decideExitIpPatrol', () => {
  const pinnedIp = '10.0.0.1'
  const failed = result('banned', 44, { egressOk: true })
  const blocked = result('blocked', 60, { egressOk: false })
  const timeout = result('timeout', null)

  it('keeps the pinned IP when it is still usable', () => {
    expect(decideExitIpPatrol({ pinnedIp, firstCheck: usable(80, pinnedIp) })).toMatchObject({
      action: 'keep',
      ip: pinnedIp
    })
  })

  it('asks for a confirmation probe when the first check fails', () => {
    expect(decideExitIpPatrol({ pinnedIp, firstCheck: failed })).toMatchObject({
      action: 'confirm',
      ip: pinnedIp
    })
    expect(
      decideExitIpPatrol({ pinnedIp, firstCheck: result('ok', 10, { egressOk: false }) })
    ).toMatchObject({ action: 'confirm' })
  })

  it('keeps the pin when the confirmation probe recovers', () => {
    expect(
      decideExitIpPatrol({ pinnedIp, firstCheck: timeout, confirmCheck: usable(90, pinnedIp) })
    ).toMatchObject({ action: 'keep', ip: pinnedIp })
  })

  it('switches to the lowest-latency usable cached candidate after confirmation fails', () => {
    const decision = decideExitIpPatrol({
      pinnedIp,
      firstCheck: failed,
      confirmCheck: blocked,
      cachedResults: {
        '10.0.0.2': usable(180, '10.0.0.2'),
        '10.0.0.3': usable(70, '10.0.0.3'),
        '10.0.0.4': result('banned', 30, { egressOk: true }),
        [pinnedIp]: usable(10, pinnedIp)
      }
    })
    expect(decision).toMatchObject({ action: 'switch', ip: '10.0.0.3', delayMs: 70 })
  })

  it('asks for a pool rescan when cached candidates are missing or all unusable', () => {
    expect(
      decideExitIpPatrol({ pinnedIp, firstCheck: failed, confirmCheck: blocked })
    ).toMatchObject({ action: 'rescan' })
    expect(
      decideExitIpPatrol({
        pinnedIp,
        firstCheck: failed,
        confirmCheck: blocked,
        cachedResults: { '10.0.0.2': result('timeout', null) }
      })
    ).toMatchObject({ action: 'rescan' })
  })

  it('switches to a usable candidate from the refreshed pool, otherwise reports no-usable', () => {
    expect(
      decideExitIpPatrol({
        pinnedIp,
        firstCheck: failed,
        confirmCheck: blocked,
        cachedResults: {},
        refreshedResults: {
          '10.0.0.9': usable(220, '10.0.0.9'),
          '10.0.0.8': result('failed', 10, { egressOk: true })
        }
      })
    ).toMatchObject({ action: 'switch', ip: '10.0.0.9', delayMs: 220 })

    expect(
      decideExitIpPatrol({
        pinnedIp,
        firstCheck: failed,
        confirmCheck: timeout,
        cachedResults: {},
        refreshedResults: { '10.0.0.8': result('blocked', 10) }
      })
    ).toMatchObject({ action: 'no-usable', ip: pinnedIp })
  })
})
