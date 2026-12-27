import { mkdtempSync, rmSync } from 'fs'
import { writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ dir: '' }))

vi.mock('../utils/dirs', () => ({
  exitIpPresetsPath: () => join(h.dir, 'exit-ip-presets.json')
}))
vi.mock('../utils/safeFile', () => ({
  atomicWriteFile: async (filePath: string, data: string) => {
    const { writeFile: write } = await import('fs/promises')
    await write(filePath, data, 'utf8')
  }
}))

async function loadPresetsModule() {
  return await import('./presets')
}

beforeEach(() => {
  vi.resetModules()
  h.dir = mkdtempSync(join(tmpdir(), 'exit-ip-presets-'))
})

afterEach(() => {
  rmSync(h.dir, { recursive: true, force: true })
})

describe('exit IP custom presets store', () => {
  it('returns an empty list when the file is missing or corrupted', async () => {
    const { loadExitIpPresets, parseExitIpPresets } = await loadPresetsModule()
    expect(await loadExitIpPresets()).toEqual([])
    await writeFile(join(h.dir, 'exit-ip-presets.json'), '{not json', 'utf8')
    expect(await loadExitIpPresets()).toEqual([])
    expect(parseExitIpPresets(null)).toEqual([])
    expect(parseExitIpPresets({ presets: [] })).toEqual([])
    expect(parseExitIpPresets({ presets: 'nope' })).toEqual([])
  })

  it('parses valid entries, skips invalid ones and dedupes ids', async () => {
    const { parseExitIpPresets } = await loadPresetsModule()
    const presets = parseExitIpPresets({
      version: 1,
      presets: [
        {
          id: 'p-1',
          name: ' Example ',
          url: 'https://example.org/status',
          bannedKeywords: ['Blocked'],
          okKeywords: ['Ready'],
          blockedKeywords: ['Captcha'],
          okStatuses: [200, 204, 999],
          followRedirects: false,
          cfChallengeDetection: false,
          createdAt: 100,
          updatedAt: 200
        },
        { id: 'p-1', name: 'Duplicate', url: 'https://other.example/' },
        { id: 'bad id!', name: 'Bad id', url: 'https://example.org/' },
        { id: 'p-2', name: '', url: 'https://example.org/' },
        { id: 'p-3', name: 'Bad url', url: 'ftp://example.org/' },
        { id: 'p-4', name: 'Defaults', url: 'https://four.example/' }
      ]
    })
    expect(presets).toEqual([
      {
        id: 'p-1',
        name: 'Example',
        url: 'https://example.org/status',
        bannedKeywords: ['blocked'],
        okKeywords: ['ready'],
        blockedKeywords: ['captcha'],
        okStatuses: [200, 204],
        followRedirects: false,
        cfChallengeDetection: false,
        createdAt: 100,
        updatedAt: 200
      },
      {
        id: 'p-4',
        name: 'Defaults',
        url: 'https://four.example/',
        bannedKeywords: [],
        okKeywords: [],
        blockedKeywords: [],
        okStatuses: [],
        followRedirects: true,
        cfChallengeDetection: true,
        createdAt: 0,
        updatedAt: 0
      }
    ])
    expect(
      parseExitIpPresets([{ id: 'p-5', name: 'Bare array', url: 'https://five.example/' }])
    ).toHaveLength(1)
  })

  it('round-trips presets through save and load', async () => {
    const { loadExitIpPresets, saveExitIpPresets } = await loadPresetsModule()
    await saveExitIpPresets([
      {
        id: 'p-abc',
        name: 'My Site',
        url: 'https://example.org/health',
        bannedKeywords: ['quota exceeded'],
        okKeywords: ['healthy'],
        blockedKeywords: ['captcha'],
        okStatuses: [200],
        followRedirects: false,
        cfChallengeDetection: false,
        createdAt: 1000,
        updatedAt: 2000
      }
    ])
    expect(await loadExitIpPresets()).toEqual([
      {
        id: 'p-abc',
        name: 'My Site',
        url: 'https://example.org/health',
        bannedKeywords: ['quota exceeded'],
        okKeywords: ['healthy'],
        blockedKeywords: ['captcha'],
        okStatuses: [200],
        followRedirects: false,
        cfChallengeDetection: false,
        createdAt: 1000,
        updatedAt: 2000
      }
    ])
  })

  it('creates and updates presets via upsertExitIpPresetList', async () => {
    const { upsertExitIpPresetList } = await loadPresetsModule()
    const created = upsertExitIpPresetList(
      [],
      { name: ' First ', url: 'https://first.example/', okKeywords: ['OK'] },
      1000
    )
    expect(created.preset.id).toMatch(/^p-/)
    expect(created.preset).toMatchObject({
      name: 'First',
      url: 'https://first.example/',
      okKeywords: ['ok'],
      okStatuses: [],
      followRedirects: true,
      cfChallengeDetection: true,
      createdAt: 1000,
      updatedAt: 1000
    })
    const updated = upsertExitIpPresetList(
      created.presets,
      { id: created.preset.id, name: 'Renamed', url: 'https://second.example/', okStatuses: [204] },
      2000
    )
    expect(updated.presets).toHaveLength(1)
    expect(updated.preset).toMatchObject({
      id: created.preset.id,
      name: 'Renamed',
      url: 'https://second.example/',
      okKeywords: [],
      okStatuses: [204],
      createdAt: 1000,
      updatedAt: 2000
    })
  })

  it('rejects invalid preset input', async () => {
    const { upsertExitIpPresetList } = await loadPresetsModule()
    expect(() => upsertExitIpPresetList([], { name: '', url: 'https://example.org/' })).toThrow()
    expect(() => upsertExitIpPresetList([], { name: 'x', url: 'javascript:alert(1)' })).toThrow()
  })
})
