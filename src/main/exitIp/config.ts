// 出口 IP 选择：纯函数（域名/IP 校验、从运行时配置提取节点、生成临时探测配置、合并 hosts 固定）。
import { isIP } from 'net'
import type { ExitIpNodeView } from '../../shared/exitIp'

const PROXY_KEYS_TO_REMOVE = [
  'mixed-port',
  'socks-port',
  'port',
  'redir-port',
  'tproxy-port',
  'external-controller',
  'external-controller-unix',
  'external-controller-pipe',
  'external-ui',
  'external-ui-url',
  'listeners',
  'secret',
  'authentication',
  'skip-auth-prefixes',
  'routing-mark'
]

export function cloneConfig<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function isDomainName(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const host = value.trim().replace(/\.$/, '')
  if (!host || host.length > 253 || !host.includes('.')) return false
  if (isIP(host)) return false
  const labels = host.split('.')
  if (labels.length < 2) return false
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return false
    if (label.startsWith('-') || label.endsWith('-')) return false
    if (!/^[A-Za-z0-9-]+$/.test(label)) return false
  }
  return /^[A-Za-z]{2,63}$/.test(labels[labels.length - 1])
}

export function normalizeHost(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid host')
  const host = value.trim().replace(/\.$/, '').toLowerCase()
  if (!isDomainName(host)) throw new Error(`Invalid host: ${String(value)}`)
  return host
}

export function normalizeIpv4(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid IP')
  const text = value.trim()
  if (isIP(text) !== 4) throw new Error(`Invalid IPv4 address: ${String(value)}`)
  return text
}

export function nodeHost(server: unknown): string {
  if (!isDomainName(server)) return ''
  return server.trim().replace(/\.$/, '').toLowerCase()
}

export function collectExitIpNodes(config: unknown): ExitIpNodeView[] {
  if (!config || typeof config !== 'object') return []
  const proxies = (config as { proxies?: unknown }).proxies
  if (!Array.isArray(proxies)) return []
  const out: ExitIpNodeView[] = []
  const seen = new Set<string>()
  for (const item of proxies) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    const server = typeof record.server === 'string' ? record.server.trim() : ''
    out.push({
      name,
      type: typeof record.type === 'string' ? record.type : '',
      server,
      host: nodeHost(server)
    })
  }
  return out
}

export function findExitIpNode(config: unknown, nodeName: string): ExitIpNodeView | undefined {
  return collectExitIpNodes(config).find((node) => node.name === nodeName)
}

export interface ExitIpRuntimeGroup {
  name: string
  type: string
  members: string[]
}

export function collectExitIpGroups(
  config: unknown,
  nodes: ExitIpNodeView[]
): ExitIpRuntimeGroup[] {
  if (!config || typeof config !== 'object') return []
  const groups = (config as { 'proxy-groups'?: unknown })['proxy-groups']
  if (!Array.isArray(groups)) return []
  const nodeNames = new Set(nodes.map((node) => node.name))
  const out: ExitIpRuntimeGroup[] = []
  for (const item of groups) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name : ''
    if (!name) continue
    const rawMembers = Array.isArray(record.proxies) ? record.proxies : []
    const members = rawMembers.filter(
      (member): member is string => typeof member === 'string' && nodeNames.has(member)
    )
    out.push({
      name,
      type: typeof record.type === 'string' ? record.type : '',
      members
    })
  }
  return out
}

function uniqueClonePrefix(existingNames: Set<string>, count: number): string {
  let prefix = '__exit_ip_'
  for (let attempt = 0; attempt < 10; attempt++) {
    let collides = false
    for (let index = 0; index < count; index++) {
      if (existingNames.has(`${prefix}${index}`)) {
        collides = true
        break
      }
    }
    if (!collides) return prefix
    prefix += '_'
  }
  return `${prefix}${Date.now()}_`
}

/**
 * 基于运行时配置生成临时探测配置：为每个候选出口 IP 克隆一个节点（只改 name/server），
 * 每个克隆节点配一个本地 mixed 监听端口（listeners 的 proxy 指向克隆名）。
 * 不修改入参。
 */
export function buildExitIpProbeConfig(
  baseConfig: unknown,
  nodeName: string,
  ips: string[],
  ports: number[]
): Record<string, unknown> {
  if (!baseConfig || typeof baseConfig !== 'object' || Array.isArray(baseConfig)) {
    throw new Error('Runtime config is not a YAML mapping')
  }
  const cfg = cloneConfig(baseConfig as Record<string, unknown>)
  const proxies = Array.isArray(cfg.proxies) ? (cfg.proxies as unknown[]) : []
  const original = proxies.find(
    (item): item is Record<string, unknown> =>
      Boolean(item) &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).name === nodeName
  )
  if (!original) throw new Error(`Proxy not found in runtime config: ${nodeName}`)
  if (ips.length !== ports.length) throw new Error('Candidate IP count does not match port count')

  for (const key of PROXY_KEYS_TO_REMOVE) delete cfg[key]
  cfg['allow-lan'] = false
  cfg['log-level'] = 'warning'
  cfg.tun = { enable: false }
  if (cfg.dns && typeof cfg.dns === 'object' && !Array.isArray(cfg.dns)) {
    const dns = { ...(cfg.dns as Record<string, unknown>) }
    delete dns.listen
    cfg.dns = dns
  }

  const existingNames = new Set(
    proxies
      .map((item) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>).name : undefined
      )
      .filter((name): name is string => typeof name === 'string')
  )
  const prefix = uniqueClonePrefix(existingNames, ips.length)
  const clones: Record<string, unknown>[] = []
  const listeners: Record<string, unknown>[] = []
  ips.forEach((ip, index) => {
    const cloneName = `${prefix}${index}`
    const clone = cloneConfig(original)
    clone.name = cloneName
    clone.server = ip
    clones.push(clone)
    listeners.push({
      name: `${prefix}listener_${index}`,
      type: 'mixed',
      port: ports[index],
      listen: '127.0.0.1',
      proxy: cloneName
    })
  })
  cfg.proxies = [...clones, ...proxies.filter((item) => Boolean(item) && typeof item === 'object')]
  cfg.listeners = listeners
  cfg.mode = 'rule'
  return cfg
}

/**
 * 把 exit-ip 固定记录合并进运行时配置的 hosts（返回新对象，不修改入参）。
 * 保留订阅/受控配置里已有的 hosts 条目，同名条目由固定记录覆盖。
 */
export function mergeExitIpHosts(
  profile: Record<string, unknown>,
  pins: Record<string, string>
): Record<string, unknown> {
  const entries = Object.entries(pins || {}).filter(
    ([host, ip]) => isDomainName(host) && typeof ip === 'string' && isIP(ip.trim()) === 4
  )
  if (entries.length === 0) return profile
  const existing =
    profile.hosts && typeof profile.hosts === 'object' && !Array.isArray(profile.hosts)
      ? (profile.hosts as Record<string, unknown>)
      : {}
  const hosts: Record<string, unknown> = { ...existing }
  for (const [host, ip] of entries) {
    hosts[normalizeHost(host)] = ip.trim()
  }
  return { ...profile, hosts }
}
