// 自定义探测预设：保存在应用数据目录 exit-ip-presets.json（{ version: 1, presets: [...] }）。
// 损坏或缺失时按空列表处理，不影响内置预设与扫描。
import { mkdir, readFile } from 'fs/promises'
import path from 'path'
import {
  normalizeExitIpPresetInput,
  type ExitIpCustomPreset,
  type ExitIpPresetInput
} from '../../shared/exitIp'
import { exitIpPresetsPath } from '../utils/dirs'
import { atomicWriteFile } from '../utils/safeFile'

export const EXIT_IP_MAX_PRESETS = 50

const PRESET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanTime(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n)
}

/** 把一条持久化的预设转成合法对象；不合法返回 null。 */
export function parseExitIpPreset(value: unknown): ExitIpCustomPreset | null {
  if (!isRecord(value)) return null
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!PRESET_ID_PATTERN.test(id)) return null
  let fields
  try {
    fields = normalizeExitIpPresetInput({
      name: typeof value.name === 'string' ? value.name : '',
      url: typeof value.url === 'string' ? value.url : '',
      bannedKeywords: Array.isArray(value.bannedKeywords)
        ? (value.bannedKeywords as string[])
        : undefined,
      okKeywords: Array.isArray(value.okKeywords) ? (value.okKeywords as string[]) : undefined,
      blockedKeywords: Array.isArray(value.blockedKeywords)
        ? (value.blockedKeywords as string[])
        : undefined,
      okStatuses: Array.isArray(value.okStatuses) ? (value.okStatuses as number[]) : undefined,
      followRedirects: value.followRedirects !== false,
      cfChallengeDetection: value.cfChallengeDetection !== false
    })
  } catch {
    return null
  }
  const createdAt = cleanTime(value.createdAt)
  const updatedAt = cleanTime(value.updatedAt) || createdAt
  return { id, ...fields, createdAt, updatedAt }
}

/** 解析 exit-ip-presets.json 内容（支持对象或裸数组，跳过不合法条目、去重 id）。 */
export function parseExitIpPresets(raw: unknown): ExitIpCustomPreset[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.presets)
      ? raw.presets
      : []
  const out: ExitIpCustomPreset[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const preset = parseExitIpPreset(item)
    if (!preset || seen.has(preset.id)) continue
    seen.add(preset.id)
    out.push(preset)
    if (out.length >= EXIT_IP_MAX_PRESETS) break
  }
  return out
}

export async function loadExitIpPresets(): Promise<ExitIpCustomPreset[]> {
  let raw: string
  try {
    raw = await readFile(exitIpPresetsPath(), 'utf8')
  } catch {
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  return parseExitIpPresets(parsed)
}

export async function saveExitIpPresets(presets: ExitIpCustomPreset[]): Promise<void> {
  const target = exitIpPresetsPath()
  await mkdir(path.dirname(target), { recursive: true })
  const payload = { version: 1, presets: parseExitIpPresets(presets) }
  await atomicWriteFile(target, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8' })
}

export function createExitIpPresetId(): string {
  const random = Math.random().toString(36).slice(2, 8)
  return `p-${Date.now().toString(36)}-${random}`
}

export interface ExitIpPresetUpdateResult {
  presets: ExitIpCustomPreset[]
  preset: ExitIpCustomPreset
}

/** 新建或更新预设（纯内存操作，便于单测；实际持久化由调用方 saveExitIpPresets 完成）。 */
export function upsertExitIpPresetList(
  presets: ExitIpCustomPreset[],
  input: ExitIpPresetInput,
  now = Date.now()
): ExitIpPresetUpdateResult {
  const fields = normalizeExitIpPresetInput(input)
  const requestedId = typeof input.id === 'string' ? input.id.trim() : ''
  const existingIndex = requestedId ? presets.findIndex((preset) => preset.id === requestedId) : -1
  if (existingIndex >= 0) {
    const existing = presets[existingIndex]
    const updated: ExitIpCustomPreset = {
      ...existing,
      ...fields,
      updatedAt: now
    }
    const next = [...presets]
    next[existingIndex] = updated
    return { presets: next, preset: updated }
  }
  const id =
    requestedId && PRESET_ID_PATTERN.test(requestedId) ? requestedId : createExitIpPresetId()
  const created: ExitIpCustomPreset = {
    id,
    ...fields,
    createdAt: now,
    updatedAt: now
  }
  return { presets: [...presets, created], preset: created }
}
