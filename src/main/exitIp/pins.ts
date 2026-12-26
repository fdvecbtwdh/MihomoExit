// 出口 IP 固定记录：保存在应用数据目录 exit-ip-pins.json（{ pins: { host: ip } }）。
// 生成运行时配置时由 factory.ts 调 applyExitIpPinsToProfile 合并进 hosts，
// 因此订阅更新/配置重载/内核重启后固定会自动重建。
import { mkdir, readFile } from 'fs/promises'
import path from 'path'
import { exitIpPinsPath } from '../utils/dirs'
import { atomicWriteFile } from '../utils/safeFile'
import { isDomainName, mergeExitIpHosts, normalizeHost, normalizeIpv4 } from './config'

export async function loadExitIpPins(): Promise<Record<string, string>> {
  let raw: string
  try {
    raw = await readFile(exitIpPinsPath(), 'utf8')
  } catch {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  const record = parsed && typeof parsed === 'object' ? (parsed as { pins?: unknown }).pins : null
  if (!record || typeof record !== 'object' || Array.isArray(record)) return {}
  const pins: Record<string, string> = {}
  for (const [host, ip] of Object.entries(record as Record<string, unknown>)) {
    if (!isDomainName(host) || typeof ip !== 'string') continue
    try {
      pins[normalizeHost(host)] = normalizeIpv4(ip)
    } catch {
      // 跳过不合法条目
    }
  }
  return pins
}

export async function saveExitIpPins(pins: Record<string, string>): Promise<void> {
  const clean: Record<string, string> = {}
  for (const [host, ip] of Object.entries(pins || {})) {
    try {
      clean[normalizeHost(host)] = normalizeIpv4(ip)
    } catch {
      // 跳过不合法条目
    }
  }
  const target = exitIpPinsPath()
  await mkdir(path.dirname(target), { recursive: true })
  await atomicWriteFile(target, `${JSON.stringify({ pins: clean }, null, 2)}\n`, {
    encoding: 'utf8'
  })
}

/** 生成运行时配置时调用：把固定记录合并进 hosts（不修改入参）。 */
export async function applyExitIpPinsToProfile(
  profile: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const pins = await loadExitIpPins()
  return mergeExitIpHosts(profile, pins)
}
