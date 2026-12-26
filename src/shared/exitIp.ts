// 出口 IP 选择（Exit IP picker）共享类型与纯函数，主进程与渲染进程共用。

export type ExitIpProbeState = 'pending' | 'ok' | 'banned' | 'blocked' | 'timeout' | 'failed'

export interface ExitIpProbeTarget {
  id: string
  name: string
  url: string
  bannedKeywords: string[]
  okKeywords: string[]
  blockedKeywords: string[]
}

export const EXIT_IP_EHENTAI_TARGET: ExitIpProbeTarget = {
  id: 'e-hentai',
  name: 'E-Hentai',
  url: 'https://e-hentai.org/',
  bannedKeywords: ['temporarily banned', 'excessive request rate', 'excessive pageloads'],
  okKeywords: ['e-hentai'],
  blockedKeywords: ['just a moment', 'attention required', 'cf-chl', 'challenge-platform']
}

export interface ExitIpTargetInput {
  name?: string
  url: string
  bannedKeywords?: string[]
  okKeywords?: string[]
  blockedKeywords?: string[]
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

export interface ExitIpPinView {
  host: string
  ip: string
  // true = 当前实际出口与固定 IP 一致；false = 不一致或无法验证；null = 当前没有选中使用该域名的节点
  active: boolean | null
  egressIp: string
  usedBy: string[]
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

export interface ExitIpSnapshot {
  job: ExitIpJob
  pins: ExitIpPinView[]
  nodes: ExitIpNodeView[]
  groups: ExitIpGroupView[]
  defaultNode: string
  mixedPort: number
}

export interface ExitIpScanRequest {
  node: string
  target?: ExitIpTargetInput
  timeoutSeconds?: number
  workers?: number
}

export interface ExitIpPinRequest {
  host: string
  ip: string
}

export interface ExitIpUnpinRequest {
  host?: string
  all?: boolean
}

export const EXIT_IP_DEFAULT_TIMEOUT_S = 8
export const EXIT_IP_MIN_TIMEOUT_S = 3
export const EXIT_IP_MAX_TIMEOUT_S = 30
export const EXIT_IP_DEFAULT_WORKERS = 8
export const EXIT_IP_MAX_WORKERS = 16

function cleanKeywords(value: unknown): string[] {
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

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value.trim())
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

export function normalizeExitIpTarget(input?: ExitIpTargetInput | null): ExitIpProbeTarget {
  if (!input || !isHttpUrl(input.url)) return { ...EXIT_IP_EHENTAI_TARGET }
  const url = input.url.trim()
  if (url === EXIT_IP_EHENTAI_TARGET.url && !input.bannedKeywords && !input.okKeywords) {
    return { ...EXIT_IP_EHENTAI_TARGET }
  }
  let hostname = url
  try {
    hostname = new URL(url).hostname
  } catch {
    // url 已校验，不会走到这里
  }
  const banned = cleanKeywords(input.bannedKeywords)
  const okKeywords = cleanKeywords(input.okKeywords)
  return {
    id: 'custom',
    name: (input.name || hostname).trim().slice(0, 60) || hostname,
    url,
    bannedKeywords: banned.length > 0 ? banned : EXIT_IP_EHENTAI_TARGET.bannedKeywords,
    okKeywords:
      okKeywords.length > 0 ? okKeywords : [hostname.split('.').slice(-2, -1)[0] || hostname],
    blockedKeywords: (() => {
      const list = cleanKeywords(input.blockedKeywords)
      return list.length > 0 ? list : EXIT_IP_EHENTAI_TARGET.blockedKeywords
    })()
  }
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
