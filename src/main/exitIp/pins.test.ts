import { mkdtempSync, rmSync } from 'fs'
import { writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
