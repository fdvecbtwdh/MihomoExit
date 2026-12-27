// 出口 IP 固定记录：保存在应用数据目录 exit-ip-pins.json。
// 新格式：{ version: 2, auto: {...}, pins: { host: ip }, items: { host: meta } }；
// 旧格式 { pins: { host: ip } } 仍可正常读取（items 补为手动固定，auto 用默认值）。
// 生成运行时配置时由 factory.ts 调 applyExitIpPinsToProfile 合并进 hosts，
// 因此订阅更新/配置重载/内核重启后固定会自动重建。
import { mkdir, readFile } from 'fs/promises'
import path from 'path'
import {
  EXIT_IP_DEFAULT_INTERVAL_MINUTES,
  clampExitIpIntervalMinutes,
  clampExitIpTimeout,
  parseExitIpProbeTarget,
  type ExitIpAutoSettings,
  type ExitIpPinMeta,
  type ExitIpPinSource,
  type ExitIpProbeState
} from '../../shared/exitIp'
import { exitIpPinsPath } from '../utils/dirs'
import { atomicWriteFile } from '../utils/safeFile'
import { isDomainName, mergeExitIpHosts, normalizeHost, normalizeIpv4 } from './config'

export interface ExitIpPinStore {
  pins: Record<string, string>
  items: Record<string, ExitIpPinMeta>
  auto: ExitIpAutoSettings
}

const PROBE_STATES: ExitIpProbeState[] = ['pending', 'ok', 'banned', 'blocked', 'timeout', 'failed']
const PIN_STATUSES: Array<NonNullable<ExitIpPinMeta['status']>> = ['ok', 'no-usable', 'error', '']

function defaultAutoSettings(): ExitIpAutoSettings {
  return {
    enabled: false,
    intervalMinutes: EXIT_IP_DEFAULT_INTERVAL_MINUTES,
    lastRunAt: 0,
    lastResult: ''
  }
}

function defaultStore(): ExitIpPinStore {
  return { pins: {}, items: {}, auto: defaultAutoSettings() }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanText(value: unknown, limit = 240): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}

function cleanTime(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.round(n)
}

function cleanDelay(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.min(3_600_000, Math.round(n))
}

function cleanSource(value: unknown): ExitIpPinSource {
  return value === 'auto' ? 'auto' : 'manual'
}

function sanitizePinMeta(value: unknown): ExitIpPinMeta {
  const record = isRecord(value) ? value : {}
  const meta: ExitIpPinMeta = { source: cleanSource(record.source) }
  const target = parseExitIpProbeTarget(record.target)
  if (target) meta.target = target
  const node = cleanText(record.node, 120)
  if (node) meta.node = node
  const delayMs = cleanDelay(record.delayMs)
  if (delayMs !== undefined) meta.delayMs = delayMs
  if (typeof record.timeoutSeconds === 'number' || typeof record.timeoutSeconds === 'string') {
    const n = Number(record.timeoutSeconds)
    if (Number.isFinite(n)) meta.timeoutSeconds = clampExitIpTimeout(n)
  }
  const pinnedAt = cleanTime(record.pinnedAt)
  if (pinnedAt) meta.pinnedAt = pinnedAt
  const lastCheckAt = cleanTime(record.lastCheckAt)
  if (lastCheckAt) meta.lastCheckAt = lastCheckAt
  const lastCheckState = cleanText(record.lastCheckState, 20) as ExitIpProbeState | ''
  if (PROBE_STATES.includes(lastCheckState as ExitIpProbeState)) {
    meta.lastCheckState = lastCheckState as ExitIpProbeState
  }
  const lastCheckDetail = cleanText(record.lastCheckDetail)
  if (lastCheckDetail) meta.lastCheckDetail = lastCheckDetail
  const lastSwitchAt = cleanTime(record.lastSwitchAt)
  if (lastSwitchAt) meta.lastSwitchAt = lastSwitchAt
  const lastSwitchFrom = cleanText(record.lastSwitchFrom, 64)
  if (lastSwitchFrom) meta.lastSwitchFrom = lastSwitchFrom
  const lastSwitchReason = cleanText(record.lastSwitchReason)
  if (lastSwitchReason) meta.lastSwitchReason = lastSwitchReason
  const lastError = cleanText(record.lastError)
  if (lastError) meta.lastError = lastError
  const status = cleanText(record.status, 20) as NonNullable<ExitIpPinMeta['status']>
  if (status && PIN_STATUSES.includes(status)) meta.status = status
  if (Array.isArray(record.candidates)) {
    const candidates: string[] = []
    for (const item of record.candidates) {
      if (typeof item !== 'string') continue
      try {
        const ip = normalizeIpv4(item)
        if (!candidates.includes(ip)) candidates.push(ip)
      } catch {
        // 跳过不合法候选
      }
      if (candidates.length >= 64) break
    }
    if (candidates.length > 0) meta.candidates = candidates
  }
  return meta
}

function sanitizePinsMap(value: unknown): Record<string, string> {
  const pins: Record<string, string> = {}
  if (!isRecord(value)) return pins
  for (const [host, ip] of Object.entries(value)) {
    if (!isDomainName(host) || typeof ip !== 'string') continue
    try {
      pins[normalizeHost(host)] = normalizeIpv4(ip)
    } catch {
      // 跳过不合法条目
    }
  }
  return pins
}

/** 解析 exit-ip-pins.json 内容（兼容旧格式 { pins: { host: ip } } 与损坏数据）。 */
export function parseExitIpPinStore(raw: unknown): ExitIpPinStore {
  if (!isRecord(raw)) return defaultStore()
  const pins = sanitizePinsMap(raw.pins)
  const rawItems = isRecord(raw.items) ? raw.items : {}
  const items: Record<string, ExitIpPinMeta> = {}
  for (const host of Object.keys(pins)) {
    items[host] = sanitizePinMeta(rawItems[host])
  }
  const rawAuto = isRecord(raw.auto) ? raw.auto : {}
  const auto: ExitIpAutoSettings = {
    enabled: rawAuto.enabled === true,
    intervalMinutes: clampExitIpIntervalMinutes(
      rawAuto.intervalMinutes === undefined
        ? EXIT_IP_DEFAULT_INTERVAL_MINUTES
        : rawAuto.intervalMinutes
    ),
    lastRunAt: cleanTime(rawAuto.lastRunAt),
    lastResult: cleanText(rawAuto.lastResult)
  }
  return { pins, items, auto }
}

export async function loadExitIpPinStore(): Promise<ExitIpPinStore> {
  let raw: string
  try {
    raw = await readFile(exitIpPinsPath(), 'utf8')
  } catch {
    return defaultStore()
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return defaultStore()
  }
  return parseExitIpPinStore(parsed)
}

async function writeExitIpPinStore(store: ExitIpPinStore): Promise<void> {
  const clean = parseExitIpPinStore(store)
  const target = exitIpPinsPath()
  await mkdir(path.dirname(target), { recursive: true })
  const payload = {
    version: 2,
    auto: clean.auto,
    pins: clean.pins,
    items: clean.items
  }
  await atomicWriteFile(target, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8'
  })
}

export async function saveExitIpPinStore(store: ExitIpPinStore): Promise<void> {
  await writeExitIpPinStore(store)
}

export async function loadExitIpPins(): Promise<Record<string, string>> {
  const store = await loadExitIpPinStore()
  return store.pins
}

export async function saveExitIpPins(pins: Record<string, string>): Promise<void> {
  const current = await loadExitIpPinStore()
  const clean = sanitizePinsMap(pins || {})
  const items: Record<string, ExitIpPinMeta> = {}
  for (const host of Object.keys(clean)) {
    items[host] = current.items[host] ?? { source: 'manual' }
  }
  await writeExitIpPinStore({ pins: clean, items, auto: current.auto })
}

/** 生成运行时配置时调用：把固定记录合并进 hosts（不修改入参）。 */
export async function applyExitIpPinsToProfile(
  profile: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const pins = await loadExitIpPins()
  return mergeExitIpHosts(profile, pins)
}
