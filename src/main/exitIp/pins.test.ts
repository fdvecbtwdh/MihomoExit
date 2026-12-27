import { mkdtempSync, rmSync } from 'fs'
import { writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EXIT_IP_HANIME1_TARGET } from '../../shared/exitIp'

const h = vi.hoisted(() => ({ dir: '' }))

vi.mock('../utils/dirs', () => ({
  exitIpPinsPath: () => join(h.dir, 'exit-ip-pins.json')
}))
vi.mock('../utils/safeFile', () => ({
  atomicWriteFile: async (filePath: string, data: string) => {
    const { writeFile: write } = await import('fs/promises')
    await write(filePath, data, 'utf8')
  }
}))

async function loadPinsModule() {
  return await import('./pins')
}

beforeEach(() => {
  vi.resetModules()
  h.dir = mkdtempSync(join(tmpdir(), 'exit-ip-pins-'))
})

afterEach(() => {
  rmSync(h.dir, { recursive: true, force: true })
})

describe('exit IP pins store', () => {
  it('returns an empty map when the file is missing', async () => {
    const { loadExitIpPins } = await loadPinsModule()
    expect(await loadExitIpPins()).toEqual({})
  })

  it('round-trips valid pins and normalizes hosts', async () => {
    const { loadExitIpPins, saveExitIpPins } = await loadPinsModule()
    await saveExitIpPins({
      'Node.Example.com.': '20.3.97.97',
      bad_host: '1.2.3.4',
      'b.example.com': 'oops'
    })
    expect(await loadExitIpPins()).toEqual({ 'node.example.com': '20.3.97.97' })
  })

  it('ignores corrupted files', async () => {
    const { loadExitIpPins } = await loadPinsModule()
    await writeFile(join(h.dir, 'exit-ip-pins.json'), '{not json', 'utf8')
    expect(await loadExitIpPins()).toEqual({})
    await writeFile(join(h.dir, 'exit-ip-pins.json'), JSON.stringify({ pins: [] }), 'utf8')
    expect(await loadExitIpPins()).toEqual({})
  })

  it('loads the legacy { pins: { host: ip } } format as manual pins with default auto settings', async () => {
    const { loadExitIpPinStore } = await loadPinsModule()
    await writeFile(
      join(h.dir, 'exit-ip-pins.json'),
      JSON.stringify({ pins: { 'Node.Example.com.': '20.3.97.97' } }),
      'utf8'
    )
    const store = await loadExitIpPinStore()
    expect(store.pins).toEqual({ 'node.example.com': '20.3.97.97' })
    expect(store.items['node.example.com']).toEqual({ source: 'manual' })
    expect(store.auto).toEqual({
      enabled: false,
      intervalMinutes: 5,
      lastRunAt: 0,
      lastResult: ''
    })
  })

  it('sanitizes extended pin metadata, auto settings and corrupt item fields', async () => {
    const { loadExitIpPinStore } = await loadPinsModule()
    await writeFile(
      join(h.dir, 'exit-ip-pins.json'),
      JSON.stringify({
        version: 2,
        auto: { enabled: true, intervalMinutes: 999, lastRunAt: 123456, lastResult: 'ok' },
        pins: { 'a.example.com': '1.2.3.4', 'b.example.com': 'not-ip' },
        items: {
          'a.example.com': {
            source: 'auto',
            target: { url: 'bad' },
            node: 'node-a',
            delayMs: 123.4,
            timeoutSeconds: 999,
            lastCheckAt: 111,
            lastCheckState: 'nonsense',
            lastCheckDetail: ' detail ',
            lastSwitchFrom: '5.6.7.8',
            lastSwitchReason: 'reason',
            status: 'no-usable',
            candidates: ['1.2.3.4', 'bad', '5.6.7.8', '1.2.3.4']
          },
          'ghost.example.com': { source: 'manual' }
        }
      }),
      'utf8'
    )
    const store = await loadExitIpPinStore()
    expect(store.pins).toEqual({ 'a.example.com': '1.2.3.4' })
    expect(store.auto).toMatchObject({
      enabled: true,
      intervalMinutes: 60,
      lastRunAt: 123456,
      lastResult: 'ok'
    })
    expect(store.items['a.example.com']).toEqual({
      source: 'auto',
      node: 'node-a',
      delayMs: 123,
      timeoutSeconds: 30,
      lastCheckAt: 111,
      lastCheckDetail: 'detail',
      lastSwitchFrom: '5.6.7.8',
      lastSwitchReason: 'reason',
      status: 'no-usable',
      candidates: ['1.2.3.4', '5.6.7.8']
    })
    expect(store.items['ghost.example.com']).toBeUndefined()
  })

  it('round-trips the extended store including auto settings and target metadata', async () => {
    const { loadExitIpPinStore, saveExitIpPinStore } = await loadPinsModule()
    await saveExitIpPinStore({
      pins: { 'a.example.com': '1.2.3.4' },
      items: {
        'a.example.com': {
          source: 'auto',
          target: EXIT_IP_HANIME1_TARGET,
          node: 'node-a',
          delayMs: 90,
          timeoutSeconds: 12,
          pinnedAt: 1000,
          lastCheckAt: 2000,
          lastCheckState: 'ok',
          lastCheckDetail: 'ok',
          lastSwitchAt: 1500,
          lastSwitchFrom: '9.9.9.9',
          lastSwitchReason: 'switched',
          status: 'ok',
          candidates: ['1.2.3.4', '9.9.9.9']
        }
      },
      auto: { enabled: true, intervalMinutes: 7, lastRunAt: 3000, lastResult: 'checked' }
    })
    const store = await loadExitIpPinStore()
    expect(store.pins).toEqual({ 'a.example.com': '1.2.3.4' })
    expect(store.auto).toEqual({
      enabled: true,
      intervalMinutes: 7,
      lastRunAt: 3000,
      lastResult: 'checked'
    })
    expect(store.items['a.example.com']).toMatchObject({
      source: 'auto',
      target: EXIT_IP_HANIME1_TARGET,
      node: 'node-a',
      delayMs: 90,
      timeoutSeconds: 12,
      lastSwitchFrom: '9.9.9.9',
      lastSwitchReason: 'switched',
      status: 'ok',
      candidates: ['1.2.3.4', '9.9.9.9']
    })
  })

  it('keeps auto settings when saving legacy flat pins', async () => {
    const { saveExitIpPins, loadExitIpPinStore } = await loadPinsModule()
    await writeFile(
      join(h.dir, 'exit-ip-pins.json'),
      JSON.stringify({
        auto: { enabled: true, intervalMinutes: 9, lastRunAt: 0, lastResult: '' },
        pins: { 'old.example.com': '1.1.1.1' },
        items: { 'old.example.com': { source: 'auto' } }
      }),
      'utf8'
    )
    await saveExitIpPins({ 'new.example.com': '2.2.2.2' })
    const store = await loadExitIpPinStore()
    expect(store.pins).toEqual({ 'new.example.com': '2.2.2.2' })
    expect(store.auto.enabled).toBe(true)
    expect(store.auto.intervalMinutes).toBe(9)
    expect(store.items['new.example.com']).toEqual({ source: 'manual' })
    expect(store.items['old.example.com']).toBeUndefined()
  })

  it('merges pins into the runtime profile hosts for config generation', async () => {
    const { saveExitIpPins, applyExitIpPinsToProfile } = await loadPinsModule()
    await saveExitIpPins({ 'node.example.com': '20.3.97.97' })
    const profile = { hosts: { 'dns.alidns.com': '223.5.5.5' }, proxies: [] }
    const merged = await applyExitIpPinsToProfile(profile)
    expect(merged.hosts).toEqual({
      'dns.alidns.com': '223.5.5.5',
      'node.example.com': '20.3.97.97'
    })
    expect(profile.hosts).toEqual({ 'dns.alidns.com': '223.5.5.5' })
  })
})
