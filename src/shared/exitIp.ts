// 出口 IP 选择（Exit IP picker）共享类型与纯函数，主进程与渲染进程共用。

export type ExitIpProbeState = 'pending' | 'ok' | 'banned' | 'blocked' | 'timeout' | 'failed'

// Cloudflare 挑战/拦截页的通用正文特征（大小写不敏感）。注意不要用 cf-ray 做判定：
// 正常使用 Cloudflare 的站点也会带 cf-ray / server: cloudflare。
export const EXIT_IP_CF_CHALLENGE_KEYWORDS = [
  'just a moment',
  'attention required',
  'checking your browser',
  'verify you are human',
  'cf-chl',
  'challenge-platform',
  '__cf_chl'
] as const

export const EXIT_IP_EHENTAI_TARGET: ExitIpProbeTarget = {
  id: 'e-hentai',
  name: 'E-Hentai',
  url: 'https://e-hentai.org/',
  bannedKeywords: ['temporarily banned', 'excessive request rate', 'excessive pageloads'],
  okKeywords: ['e-hentai'],
  blockedKeywords: [...EXIT_IP_CF_CHALLENGE_KEYWORDS],
  okStatuses: [],
  followRedirects: true,
  cfChallengeDetection: true
}

// hanime1.me 实测（2026-12-27）：被 Cloudflare 拦截时返回 HTTP 403 + `cf-mitigated: challenge`，
// 正文标题为 `Just a moment...`（同时仍会包含 "hanime1" 字样）；正常页面为 200 且含 hanime1。
export const EXIT_IP_HANIME1_TARGET: ExitIpProbeTarget = {
  id: 'hanime1',
  name: 'hanime1.me',
  url: 'https://hanime1.me/',
  bannedKeywords: [],
  okKeywords: ['hanime1'],
  blockedKeywords: [],
  okStatuses: [],
  followRedirects: true,
  cfChallengeDetection: true
}

// 通用目标：只看可接受状态码（默认 200-399）+ Cloudflare 拦截 + 可选关键词，适合任意 URL。
export const EXIT_IP_GENERIC_TARGET: ExitIpProbeTarget = {
  id: 'generic',
  name: 'Generic',
  url: 'https://api.ipify.org?format=json',
  bannedKeywords: [],
  okKeywords: [],
  blockedKeywords: [],
  okStatuses: [],
  followRedirects: true,
  cfChallengeDetection: true
}

export const EXIT_IP_BUILTIN_TARGETS: ExitIpProbeTarget[] = [
  EXIT_IP_EHENTAI_TARGET,
  EXIT_IP_HANIME1_TARGET,
  EXIT_IP_GENERIC_TARGET
]

export interface ExitIpProbeTarget {
  id: string
  name: string
  url: string
  bannedKeywords: string[]
  okKeywords: string[]
  blockedKeywords: string[]
  // 可接受的 HTTP 状态码；空数组表示默认 200-399
  okStatuses: number[]
  followRedirects: boolean
  cfChallengeDetection: boolean
}

export interface ExitIpTargetInput {
  id?: string
  name?: string
  url?: string
  bannedKeywords?: string[]
  okKeywords?: string[]
  blockedKeywords?: string[]
  okStatuses?: number[]
  followRedirects?: boolean
  cfChallengeDetection?: boolean
}

export interface ExitIpProbeResult {
  state: ExitIpProbeState
  ok: boolean
  status: number | null
  delayMs: number | null
  error: string
  detail: string
  egressIp: string
  egressOk: boolean
}

export interface ExitIpJob {
  state: 'idle' | 'running' | 'done' | 'error'
  node: string
  host: string
  pool: string[]
  results: Record<string, ExitIpProbeResult>
  total: number
  done: number
  error: string
  startedAt: number
  finishedAt: number | null
  cancelled: boolean
  target: ExitIpProbeTarget
}

export type ExitIpPinSource = 'auto' | 'manual'

export interface ExitIpPinMeta {
  source: ExitIpPinSource
  target?: ExitIpProbeTarget
  node?: string
  delayMs?: number | null
  timeoutSeconds?: number
  pinnedAt?: number
  lastCheckAt?: number
  lastCheckState?: ExitIpProbeState | ''
  lastCheckDetail?: string
  lastSwitchAt?: number
  lastSwitchFrom?: string
  lastSwitchReason?: string
  lastError?: string
  status?: 'ok' | 'no-usable' | 'error' | ''
  candidates?: string[]
}

export interface ExitIpAutoSettings {
  enabled: boolean
  intervalMinutes: number
  lastRunAt: number
  lastResult: string
}

export interface ExitIpPinView {
  host: string
  ip: string
  // true = 当前实际出口与固定 IP 一致；false = 不一致或无法验证；null = 当前没有选中使用该域名的节点
  active: boolean | null
  egressIp: string
  usedBy: string[]
  source: ExitIpPinSource
  targetName: string
  node: string
  delayMs: number | null
  pinnedAt: number
  lastCheckAt: number
  lastCheckState: ExitIpProbeState | ''
  lastCheckDetail: string
  lastSwitchAt: number
  lastSwitchFrom: string
  lastSwitchReason: string
  lastError: string
  status: 'ok' | 'no-usable' | 'error' | ''
  candidateCount: number
}

export interface ExitIpNodeView {
  name: string
  type: string
  server: string
  // 节点 server 是域名时为域名，否则为空串（IP 节点没有出口池）
  host: string
}

export interface ExitIpGroupView {
  name: string
  type: string
  now: string
  members: string[]
}

export interface ExitIpAutoDomainResult {
  host: string
  nodes: string[]
  state: 'pending' | 'scanning' | 'probing' | 'done' | 'skipped' | 'error'
  pool: string[]
  results: Record<string, ExitIpProbeResult>
  total: number
  done: number
  error: string
  message: string
  bestIp: string
  bestDelayMs: number | null
  pinned: boolean
  source: ExitIpPinSource | ''
}

export interface ExitIpAutoJob {
  state: 'idle' | 'running' | 'done' | 'error'
  target: ExitIpProbeTarget
  domains: ExitIpAutoDomainResult[]
  total: number
  done: number
  currentHost: string
  error: string
  startedAt: number
  finishedAt: number | null
  cancelled: boolean
  pinnedCount: number
}

export interface ExitIpCustomPreset {
  id: string
  name: string
  url: string
  bannedKeywords: string[]
  okKeywords: string[]
  blockedKeywords: string[]
  okStatuses: number[]
  followRedirects: boolean
  cfChallengeDetection: boolean
  createdAt: number
  updatedAt: number
}

export interface ExitIpPresetInput {
  id?: string
  name: string
  url: string
  bannedKeywords?: string[]
  okKeywords?: string[]
  blockedKeywords?: string[]
  okStatuses?: number[]
  followRedirects?: boolean
  cfChallengeDetection?: boolean
}

export interface ExitIpPresetDeleteRequest {
  id: string
}

export interface ExitIpAutoView {
  enabled: boolean
  intervalMinutes: number
  lastRunAt: number
  lastResult: string
}

export interface ExitIpPatrolView {
  running: boolean
  lastRunAt: number
  lastResult: string
  nextRunAt: number
}

export interface ExitIpSnapshot {
  job: ExitIpJob
  autoJob: ExitIpAutoJob
  pins: ExitIpPinView[]
  nodes: ExitIpNodeView[]
  groups: ExitIpGroupView[]
  defaultNode: string
  mixedPort: number
  presets: ExitIpCustomPreset[]
  auto: ExitIpAutoView
  patrol: ExitIpPatrolView
}

export interface ExitIpScanRequest {
  node: string
  target?: ExitIpTargetInput
  timeoutSeconds?: number
  workers?: number
}

export interface ExitIpAutoScanRequest {
  target?: ExitIpTargetInput
  timeoutSeconds?: number
  workers?: number
}

export interface ExitIpSetAutoRequest {
  enabled?: boolean
  intervalMinutes?: number
}

export interface ExitIpPinRequest {
  host: string
  ip: string
  target?: ExitIpTargetInput
  delayMs?: number
}

export interface ExitIpUnpinRequest {
  host?: string
  all?: boolean
}

export interface ExitIpInspectRequest {
  url: string
  timeoutSeconds?: number
}

export interface ExitIpTargetInspectResult {
  url: string
  status: number | null
  title: string
  server: string
  cfMitigated: string
  blocked: boolean
  blockedReason: string
  via: 'proxy' | 'direct'
  delayMs: number | null
  keywords: string[]
  suggested: ExitIpPresetInput | null
  error: string
}

export const EXIT_IP_DEFAULT_TIMEOUT_S = 8
export const EXIT_IP_MIN_TIMEOUT_S = 3
export const EXIT_IP_MAX_TIMEOUT_S = 30
export const EXIT_IP_DEFAULT_WORKERS = 8
export const EXIT_IP_MAX_WORKERS = 16
export const EXIT_IP_DEFAULT_INTERVAL_MINUTES = 5
export const EXIT_IP_MIN_INTERVAL_MINUTES = 1
export const EXIT_IP_MAX_INTERVAL_MINUTES = 60

export function cleanExitIpKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim().toLowerCase()
    if (!text || out.includes(text)) continue
    if (text.length > 80) continue
    out.push(text)
    if (out.length >= 20) break
  }
  return out
}

export function normalizeExitIpOkStatuses(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const out: number[] = []
  for (const item of value) {
    const n = typeof item === 'number' ? item : Number(item)
    if (!Number.isInteger(n) || n < 100 || n > 599) continue
    if (out.includes(n)) continue
    out.push(n)
    if (out.length >= 20) break
  }
  return out
}

export function isExitIpHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value.trim())
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function cloneExitIpTarget(target: ExitIpProbeTarget): ExitIpProbeTarget {
  return {
    ...target,
    bannedKeywords: [...target.bannedKeywords],
    okKeywords: [...target.okKeywords],
    blockedKeywords: [...target.blockedKeywords],
    okStatuses: [...target.okStatuses]
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function hasExplicitTargetOverrides(input: ExitIpTargetInput): boolean {
  return (
    input.bannedKeywords !== undefined ||
    input.okKeywords !== undefined ||
    input.blockedKeywords !== undefined ||
    (input.okStatuses !== undefined && input.okStatuses.length > 0) ||
    input.followRedirects !== undefined ||
    input.cfChallengeDetection !== undefined
  )
}

export function normalizeExitIpTarget(input?: ExitIpTargetInput | null): ExitIpProbeTarget {
  const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : ''
  if (input && id === EXIT_IP_EHENTAI_TARGET.id && !hasExplicitTargetOverrides(input)) {
    return cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
  }
  if (input && id === EXIT_IP_HANIME1_TARGET.id && !hasExplicitTargetOverrides(input)) {
    return cloneExitIpTarget(EXIT_IP_HANIME1_TARGET)
  }
  if (input && id === EXIT_IP_GENERIC_TARGET.id) {
    const url = isExitIpHttpUrl(input.url) ? input.url.trim() : EXIT_IP_GENERIC_TARGET.url
    const name = (input.name || EXIT_IP_GENERIC_TARGET.name).trim().slice(0, 60)
    return {
      id: EXIT_IP_GENERIC_TARGET.id,
      name: name || EXIT_IP_GENERIC_TARGET.name,
      url,
      bannedKeywords: cleanExitIpKeywords(input.bannedKeywords),
      okKeywords: cleanExitIpKeywords(input.okKeywords),
      blockedKeywords: cleanExitIpKeywords(input.blockedKeywords),
      okStatuses: normalizeExitIpOkStatuses(input.okStatuses),
      followRedirects: input.followRedirects !== false,
      cfChallengeDetection: input.cfChallengeDetection !== false
    }
  }
  if (!input || !isExitIpHttpUrl(input.url)) return cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
  const url = input.url.trim()
  if (!hasExplicitTargetOverrides(input)) {
    if (url === EXIT_IP_EHENTAI_TARGET.url) return cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
    if (url === EXIT_IP_HANIME1_TARGET.url) return cloneExitIpTarget(EXIT_IP_HANIME1_TARGET)
  }
  const hostname = hostnameOf(url) || url
  const bannedKeywords =
    input.bannedKeywords === undefined
      ? [...EXIT_IP_EHENTAI_TARGET.bannedKeywords]
      : cleanExitIpKeywords(input.bannedKeywords)
  const okKeywords =
    input.okKeywords === undefined
      ? [hostname.split('.').slice(-2, -1)[0] || hostname]
      : cleanExitIpKeywords(input.okKeywords)
  const blockedKeywords =
    input.blockedKeywords === undefined
      ? [...EXIT_IP_EHENTAI_TARGET.blockedKeywords]
      : cleanExitIpKeywords(input.blockedKeywords)
  return {
    id: 'custom',
    name: (input.name || hostname).trim().slice(0, 60) || hostname,
    url,
    bannedKeywords,
    okKeywords,
    blockedKeywords,
    okStatuses: normalizeExitIpOkStatuses(input.okStatuses),
    followRedirects: input.followRedirects !== false,
    cfChallengeDetection: input.cfChallengeDetection !== false
  }
}

/** 反序列化已保存的探测目标（pins 元数据里）；不合法返回 undefined。 */
export function parseExitIpProbeTarget(value: unknown): ExitIpProbeTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (!isExitIpHttpUrl(record.url)) return undefined
  const id = typeof record.id === 'string' ? record.id.trim().toLowerCase() : ''
  const url = String(record.url).trim()
  if (id === EXIT_IP_EHENTAI_TARGET.id && url === EXIT_IP_EHENTAI_TARGET.url) {
    return cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
  }
  if (id === EXIT_IP_HANIME1_TARGET.id && url === EXIT_IP_HANIME1_TARGET.url) {
    return cloneExitIpTarget(EXIT_IP_HANIME1_TARGET)
  }
  return normalizeExitIpTarget({
    id: id === EXIT_IP_GENERIC_TARGET.id ? id : 'custom',
    name: typeof record.name === 'string' ? record.name : undefined,
    url,
    bannedKeywords: Array.isArray(record.bannedKeywords)
      ? (record.bannedKeywords as string[])
      : undefined,
    okKeywords: Array.isArray(record.okKeywords) ? (record.okKeywords as string[]) : undefined,
    blockedKeywords: Array.isArray(record.blockedKeywords)
      ? (record.blockedKeywords as string[])
      : undefined,
    okStatuses: Array.isArray(record.okStatuses) ? (record.okStatuses as number[]) : undefined,
    followRedirects: record.followRedirects !== false,
    cfChallengeDetection: record.cfChallengeDetection !== false
  })
}

export interface NormalizedExitIpPresetFields {
  name: string
  url: string
  bannedKeywords: string[]
  okKeywords: string[]
  blockedKeywords: string[]
  okStatuses: number[]
  followRedirects: boolean
  cfChallengeDetection: boolean
}

export function normalizeExitIpPresetInput(input: ExitIpPresetInput): NormalizedExitIpPresetFields {
  if (!input || typeof input !== 'object') throw new Error('Invalid preset')
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : ''
  if (!name) throw new Error('Preset name is required')
  if (!isExitIpHttpUrl(input.url)) throw new Error('Preset URL must be an http(s) URL')
  return {
    name,
    url: input.url.trim(),
    bannedKeywords: cleanExitIpKeywords(input.bannedKeywords),
    okKeywords: cleanExitIpKeywords(input.okKeywords),
    blockedKeywords: cleanExitIpKeywords(input.blockedKeywords),
    okStatuses: normalizeExitIpOkStatuses(input.okStatuses),
    followRedirects: input.followRedirects !== false,
    cfChallengeDetection: input.cfChallengeDetection !== false
  }
}

export interface CloudflareChallengeInfo {
  detected: boolean
  reason: string
  marker: string
}

/** 通用 Cloudflare 挑战/拦截判定：只看状态、cf-mitigated 头与挑战页正文特征，不用 cf-ray。 */
export function detectExitIpCloudflareChallenge(input: {
  status?: number | null
  server?: string
  cfMitigated?: string
  body?: string
  enabled?: boolean
}): CloudflareChallengeInfo {
  if (input.enabled === false) return { detected: false, reason: '', marker: '' }
  const status = Number(input.status || 0)
  const server = String(input.server || '').toLowerCase()
  const mitigated = String(input.cfMitigated || '')
    .trim()
    .toLowerCase()
  if (mitigated.includes('challenge')) {
    return { detected: true, reason: 'cf-mitigated: challenge', marker: 'cf-mitigated' }
  }
  if (status === 503 && server.includes('cloudflare')) {
    return { detected: true, reason: 'HTTP 503 from Cloudflare', marker: '503' }
  }
  const lower = String(input.body || '').toLowerCase()
  for (const keyword of EXIT_IP_CF_CHALLENGE_KEYWORDS) {
    if (lower.includes(keyword)) {
      return { detected: true, reason: `Cloudflare challenge page (${keyword})`, marker: keyword }
    }
  }
  return { detected: false, reason: '', marker: '' }
}

export function clampExitIpTimeout(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return EXIT_IP_DEFAULT_TIMEOUT_S
  return Math.max(EXIT_IP_MIN_TIMEOUT_S, Math.min(EXIT_IP_MAX_TIMEOUT_S, Math.round(n)))
}

export function clampExitIpWorkers(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return EXIT_IP_DEFAULT_WORKERS
  return Math.max(1, Math.min(EXIT_IP_MAX_WORKERS, Math.round(n)))
}

export function clampExitIpIntervalMinutes(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return EXIT_IP_DEFAULT_INTERVAL_MINUTES
  return Math.max(
    EXIT_IP_MIN_INTERVAL_MINUTES,
    Math.min(EXIT_IP_MAX_INTERVAL_MINUTES, Math.round(n))
  )
}
