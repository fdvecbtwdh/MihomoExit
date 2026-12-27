// 出口 IP 选择的 IPC 服务：状态快照、单节点扫描、全节点自动扫描并固定、定时巡检与自动切换、
// 自定义预设、快捷生成预设、固定/取消固定（hosts + 热重载）。
import type { ChildProcess } from 'child_process'
import {
  EXIT_IP_DEFAULT_TIMEOUT_S,
  EXIT_IP_EHENTAI_TARGET,
  EXIT_IP_GENERIC_TARGET,
  clampExitIpIntervalMinutes,
  clampExitIpTimeout,
  clampExitIpWorkers,
  cloneExitIpTarget,
  isExitIpHttpUrl,
  normalizeExitIpTarget,
  type ExitIpAutoDomainResult,
  type ExitIpAutoJob,
  type ExitIpAutoScanRequest,
  type ExitIpAutoView,
  type ExitIpCustomPreset,
  type ExitIpGroupView,
  type ExitIpInspectRequest,
  type ExitIpJob,
  type ExitIpNodeView,
  type ExitIpPatrolView,
  type ExitIpPinMeta,
  type ExitIpPinRequest,
  type ExitIpPinView,
  type ExitIpPresetDeleteRequest,
  type ExitIpPresetInput,
  type ExitIpProbeResult,
  type ExitIpScanRequest,
  type ExitIpSetAutoRequest,
  type ExitIpSnapshot,
  type ExitIpTargetInspectResult,
  type ExitIpUnpinRequest
} from '../../shared/exitIp'
import { decideExitIpPatrol, isExitIpResultUsable, selectBestExitIp } from '../../shared/exitIpAuto'
import { getAppConfig } from '../config'
import { getRuntimeConfig } from '../core/factory'
import { getAxios, mihomoChangeProxy, mihomoHotReloadConfig } from '../core/mihomoApi'
import { mihomoCorePath, mihomoWorkDir } from '../utils/dirs'
import { appLogger } from '../utils/logger'
import {
  buildExitIpProbeConfig,
  cloneConfig,
  collectExitIpGroups,
  collectExitIpNodes,
  findExitIpNode,
  normalizeHost,
  normalizeIpv4
} from './config'
import { discoverExitIpPool } from './dns'
import { loadExitIpPinStore, saveExitIpPinStore, type ExitIpPinStore } from './pins'
import {
  EXIT_IP_MAX_PRESETS,
  loadExitIpPresets,
  saveExitIpPresets,
  upsertExitIpPresetList
} from './presets'
import {
  fetchExitIpViaProxy,
  inspectExitIpTargetUrl,
  pendingExitIpResult,
  probeExitIpCandidate
} from './probe'
import { ExitIpScanCancelledError, freeTcpPorts, isTcpPortOpen, runTempCoreProbes } from './runner'

const EGRESS_CACHE_TTL_MS = 10_000
const CANCEL_WAIT_MS = 2000
const MAX_CANDIDATES_STORED = 64

function logInfo(message: string): void {
  void appLogger.info(`[exitIp] ${message}`)
}

function logWarn(message: string, error?: unknown): void {
  void appLogger.warn(`[exitIp] ${message}`, error)
}

function createIdleJob(): ExitIpJob {
  return {
    state: 'idle',
    node: '',
    host: '',
    pool: [],
    results: {},
    total: 0,
    done: 0,
    error: '',
    startedAt: 0,
    finishedAt: null,
    cancelled: false,
    target: cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET)
  }
}

function createIdleAutoJob(): ExitIpAutoJob {
  return {
    state: 'idle',
    target: cloneExitIpTarget(EXIT_IP_EHENTAI_TARGET),
    domains: [],
    total: 0,
    done: 0,
    currentHost: '',
    error: '',
    startedAt: 0,
    finishedAt: null,
    cancelled: false,
    pinnedCount: 0
  }
}

let job: ExitIpJob = createIdleJob()
let autoJob: ExitIpAutoJob = createIdleAutoJob()
let cancelRequested = false
let autoCancelRequested = false
// 每个任务各自持有临时内核句柄，避免取消某一个任务时误杀另一个任务的临时内核
let singleScanProc: ChildProcess | null = null
let autoScanProc: ChildProcess | null = null
let patrolScanProc: ChildProcess | null = null
let activeRun: Promise<void> | null = null
let autoActiveRun: Promise<void> | null = null
let egressCache: { port: number; at: number; ip: string } = { port: 0, at: 0, ip: '' }

// 同一把互斥：单节点扫描、全节点自动扫描、巡检、固定/取消固定串行执行，避免互相抢占 hosts/热重载。
let lockTail: Promise<void> = Promise.resolve()
let lockBusy = false

let autoTimer: NodeJS.Timeout | null = null
let nextPatrolAt = 0
let patrolRunning = false
let schedulerStarted = false
let scheduleGeneration = 0

process.once('exit', () => {
  for (const proc of [singleScanProc, autoScanProc, patrolScanProc]) {
    try {
      proc?.kill()
    } catch {
      // ignore
    }
  }
})

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  return String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withExitIpLock<T>(task: () => Promise<T>): Promise<T> {
  const prev = lockTail
  let release!: () => void
  lockTail = new Promise<void>((resolve) => {
    release = resolve
  })
  return prev.then(async () => {
    lockBusy = true
    try {
      return await task()
    } finally {
      lockBusy = false
      release()
    }
  })
}

function isScanBusy(): boolean {
  return job.state === 'running' || autoJob.state === 'running'
}

function clonePinStore(store: ExitIpPinStore): ExitIpPinStore {
  return JSON.parse(JSON.stringify(store)) as ExitIpPinStore
}

function cloneJob(source: ExitIpJob): ExitIpJob {
  return {
    ...source,
    pool: [...source.pool],
    results: Object.fromEntries(
      Object.entries(source.results).map(([ip, result]) => [ip, { ...result }])
    ),
    target: cloneExitIpTarget(source.target)
  }
}

function cloneAutoDomain(domain: ExitIpAutoDomainResult): ExitIpAutoDomainResult {
  return {
    ...domain,
    nodes: [...domain.nodes],
    pool: [...domain.pool],
    results: Object.fromEntries(
      Object.entries(domain.results).map(([ip, result]) => [ip, { ...result }])
    )
  }
}

function cloneAutoJob(source: ExitIpAutoJob): ExitIpAutoJob {
  return {
    ...source,
    target: cloneExitIpTarget(source.target),
    domains: source.domains.map(cloneAutoDomain)
  }
}

interface RawApiProxy {
  type?: string
  now?: string
  all?: string[]
}

async function fetchApiProxies(): Promise<Record<string, RawApiProxy>> {
  try {
    const instance = await getAxios()
    const res = (await instance.get('/proxies')) as { proxies?: Record<string, RawApiProxy> }
    if (res && res.proxies && typeof res.proxies === 'object') return res.proxies
  } catch {
    // 内核未启动或控制器不可用
  }
  return {}
}

async function getMixedPort(): Promise<number> {
  try {
    const instance = await getAxios()
    const cfg = (await instance.get('/configs')) as Record<string, unknown>
    for (const key of ['mixed-port', 'port']) {
      const value = Number(cfg?.[key] ?? 0)
      if (Number.isInteger(value) && value > 0 && value < 65536) return value
    }
  } catch {
    // 继续用运行时配置兜底
  }
  try {
    const runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
    const value = Number(runtime?.['mixed-port'] ?? 0)
    if (Number.isInteger(value) && value > 0 && value < 65536) return value
  } catch {
    // ignore
  }
  return 0
}

async function currentEgressIp(port: number): Promise<string> {
  if (port <= 0) return ''
  const now = Date.now()
  if (egressCache.port === port && now - egressCache.at < EGRESS_CACHE_TTL_MS) {
    return egressCache.ip
  }
  const ip = await fetchExitIpViaProxy(port, 5000)
  egressCache = { port, at: now, ip }
  return ip
}

async function buildPinViews(
  store: ExitIpPinStore,
  groups: ExitIpGroupView[],
  nodes: ExitIpNodeView[],
  mixedPort: number
): Promise<ExitIpPinView[]> {
  const entries = Object.entries(store.pins)
  if (entries.length === 0) return []
  const nodeByName = new Map(nodes.map((node) => [node.name, node]))
  const usedByHost = new Map<string, string[]>()
  for (const group of groups) {
    if (!group.now) continue
    const node = nodeByName.get(group.now)
    if (!node || !node.host) continue
    const list = usedByHost.get(node.host) ?? []
    if (!list.includes(group.name)) list.push(group.name)
    usedByHost.set(node.host, list)
  }
  const anyUsed = entries.some(([host]) => (usedByHost.get(host) ?? []).length > 0)
  let egressIp = ''
  if (anyUsed && mixedPort > 0) egressIp = await currentEgressIp(mixedPort)
  return entries.map(([host, ip]) => {
    const usedBy = usedByHost.get(host) ?? []
    const active = usedBy.length === 0 ? null : egressIp ? egressIp === ip : false
    const meta: ExitIpPinMeta = store.items[host] || { source: 'manual' }
    return {
      host,
      ip,
      active,
      egressIp: usedBy.length > 0 ? egressIp : '',
      usedBy,
      source: meta.source === 'auto' ? 'auto' : 'manual',
      targetName: meta.target?.name || '',
      node: meta.node || '',
      delayMs: typeof meta.delayMs === 'number' ? meta.delayMs : null,
      pinnedAt: meta.pinnedAt || 0,
      lastCheckAt: meta.lastCheckAt || 0,
      lastCheckState: meta.lastCheckState || '',
      lastCheckDetail: meta.lastCheckDetail || '',
      lastSwitchAt: meta.lastSwitchAt || 0,
      lastSwitchFrom: meta.lastSwitchFrom || '',
      lastSwitchReason: meta.lastSwitchReason || '',
      lastError: meta.lastError || '',
      status: meta.status || '',
      candidateCount: meta.candidates?.length || 0
    }
  })
}

export async function getExitIpSnapshot(): Promise<ExitIpSnapshot> {
  let runtime: Record<string, unknown> = {}
  try {
    runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
  } catch (error) {
    logWarn('Failed to read runtime config', error)
  }
  const nodes = collectExitIpNodes(runtime)
  const runtimeGroups = collectExitIpGroups(runtime, nodes)
  const apiProxies = await fetchApiProxies()
  const groups: ExitIpGroupView[] = runtimeGroups.map((group) => ({
    name: group.name,
    type: group.type,
    now: typeof apiProxies[group.name]?.now === 'string' ? String(apiProxies[group.name].now) : '',
    members: group.members
  }))
  const nodeByName = new Map(nodes.map((node) => [node.name, node]))
  const groupByName = new Map(groups.map((group) => [group.name, group]))
  // 当前实际选中的节点：从第一个有选择的策略组出发，沿着「组里选中的还是组」一路解析到真实节点
  let defaultNode = ''
  for (const group of groups) {
    let cursor = group.now
    const visited = new Set<string>()
    for (let depth = 0; cursor && depth < 8; depth++) {
      if (visited.has(cursor)) break
      visited.add(cursor)
      if (nodeByName.has(cursor)) {
        defaultNode = cursor
        break
      }
      cursor = groupByName.get(cursor)?.now || ''
    }
    if (defaultNode) break
  }
  if (!defaultNode) defaultNode = nodes.find((node) => node.host)?.name ?? nodes[0]?.name ?? ''

  const mixedPort = await getMixedPort()
  const store = await loadExitIpPinStore()
  const pins = await buildPinViews(store, groups, nodes, mixedPort)
  const presets = await loadExitIpPresets()
  const auto: ExitIpAutoView = {
    enabled: store.auto.enabled,
    intervalMinutes: store.auto.intervalMinutes,
    lastRunAt: store.auto.lastRunAt,
    lastResult: store.auto.lastResult
  }
  const patrol: ExitIpPatrolView = {
    running: patrolRunning,
    lastRunAt: store.auto.lastRunAt,
    lastResult: store.auto.lastResult,
    nextRunAt: nextPatrolAt
  }
  return {
    job: cloneJob(job),
    autoJob: cloneAutoJob(autoJob),
    pins,
    nodes,
    groups,
    defaultNode,
    mixedPort,
    presets,
    auto,
    patrol
  }
}

interface HostProbeOptions {
  host: string
  nodeName: string
  ips: string[]
  runtime: Record<string, unknown>
  target: ReturnType<typeof normalizeExitIpTarget>
  timeoutMs: number
  workers: number
  shouldStop: () => boolean
  onResult?: (ip: string, result: ExitIpProbeResult) => void
  onSpawn?: (proc: ChildProcess | null) => void
}

/** 起临时内核并行探测给定候选 IP（目标站点分类 + 出口校验）。 */
async function probeHostIps(options: HostProbeOptions): Promise<Record<string, ExitIpProbeResult>> {
  const { ips, runtime, target, timeoutMs, workers, shouldStop } = options
  const results: Record<string, ExitIpProbeResult> = {}
  if (ips.length === 0) return results
  const ports = await freeTcpPorts(ips.length)
  if (shouldStop()) throw new ExitIpScanCancelledError()
  const config = buildExitIpProbeConfig(runtime, options.nodeName, ips, ports)
  const { core = 'mihomo' } = await getAppConfig()
  const corePath = mihomoCorePath(core)
  const ipByPort = new Map<number, string>(ports.map((port, index) => [port, ips[index]]))
  for (const ip of ips) results[ip] = pendingExitIpResult()
  await runTempCoreProbes({
    config,
    ports,
    corePath,
    geoSourceDir: mihomoWorkDir(),
    concurrency: workers,
    shouldStop,
    probe: async (port) => {
      const expectedIp = ipByPort.get(port) ?? ''
      return probeExitIpCandidate(port, expectedIp, target, timeoutMs)
    },
    onResult: (port, result) => {
      const ip = ipByPort.get(port)
      if (!ip) return
      results[ip] = result
      options.onResult?.(ip, result)
    },
    onSpawn: (proc) => {
      options.onSpawn?.(proc)
    }
  })
  return results
}

function summarizeResults(results: Record<string, ExitIpProbeResult>): string {
  const counts = { ok: 0, banned: 0, blocked: 0, timeout: 0, failed: 0, pending: 0 }
  for (const item of Object.values(results)) {
    if (item.state in counts) counts[item.state as keyof typeof counts] += 1
  }
  const usable = Object.values(results).filter(isExitIpResultUsable).length
  return `ok ${counts.ok} (usable ${usable}) · banned ${counts.banned} · blocked ${counts.blocked} · timeout ${counts.timeout} · failed ${counts.failed}`
}

function describeProbeResult(result: ExitIpProbeResult): string {
  const parts: string[] = [result.state]
  if (result.status !== null) parts.push(`HTTP ${result.status}`)
  if (result.error) parts.push(result.error)
  if (result.delayMs !== null) parts.push(`${result.delayMs} ms`)
  if (result.state !== 'pending') {
    parts.push(result.egressOk ? `egress ${result.egressIp || 'ok'}` : 'egress mismatch/failed')
  }
  const text = parts.join(' · ')
  return text.length > 220 ? `${text.slice(0, 217)}...` : text
}

function pickNodeForHost(
  nodes: ExitIpNodeView[],
  preferredNode: string | undefined,
  host: string
): string {
  if (preferredNode) {
    const match = nodes.find((node) => node.name === preferredNode && node.host === host)
    if (match) return match.name
  }
  return nodes.find((node) => node.host === host)?.name || ''
}

// ---------------------------------------------------------------------------
// 单节点扫描
// ---------------------------------------------------------------------------

export async function scanExitIp(request: ExitIpScanRequest): Promise<ExitIpSnapshot> {
  const nodeName = String(request?.node || '').trim()
  if (isScanBusy()) return getExitIpSnapshot()
  if (!nodeName) throw new Error('No node selected')
  const runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
  const node = findExitIpNode(runtime, nodeName)
  if (!node) throw new Error(`Node not found in runtime config: ${nodeName}`)
  if (!node.host) {
    throw new Error(
      `Node "${nodeName}" server is not a domain (${node.server || 'unknown'}); there is no exit IP pool`
    )
  }
  const target = normalizeExitIpTarget(request?.target)
  const timeoutMs = clampExitIpTimeout(request?.timeoutSeconds) * 1000
  const workers = clampExitIpWorkers(request?.workers)
  const currentJob: ExitIpJob = {
    state: 'running',
    node: nodeName,
    host: node.host,
    pool: [],
    results: {},
    total: 0,
    done: 0,
    error: '',
    startedAt: Date.now(),
    finishedAt: null,
    cancelled: false,
    target
  }
  job = currentJob
  cancelRequested = false
  activeRun = withExitIpLock(() =>
    runScan(currentJob, cloneConfig(runtime), timeoutMs, workers)
  ).catch((error) => {
    logWarn('Single scan task failed', error)
  })
  logInfo(`Scanning exit IP pool for ${nodeName} (${node.host}) with target ${target.name}`)
  return getExitIpSnapshot()
}

async function runScan(
  currentJob: ExitIpJob,
  runtime: Record<string, unknown>,
  timeoutMs: number,
  workers: number
): Promise<void> {
  try {
    if (cancelRequested) throw new ExitIpScanCancelledError()
    const pool = await discoverExitIpPool(currentJob.host, {
      shouldStop: () => cancelRequested
    })
    if (cancelRequested) throw new ExitIpScanCancelledError()
    if (pool.length === 0) {
      throw new Error('No exit IP found for this node domain (DNS queries returned nothing)')
    }
    if (job === currentJob) {
      currentJob.pool = [...pool]
      currentJob.total = pool.length
      for (const ip of pool) currentJob.results[ip] = pendingExitIpResult()
    }
    const results = await probeHostIps({
      host: currentJob.host,
      nodeName: currentJob.node,
      ips: pool,
      runtime,
      target: currentJob.target,
      timeoutMs,
      workers,
      shouldStop: () => cancelRequested,
      onResult: (ip, result) => {
        if (job !== currentJob) return
        currentJob.results[ip] = { ...result }
        currentJob.done = Math.min(currentJob.total, currentJob.done + 1)
      },
      onSpawn: (proc) => {
        singleScanProc = proc
      }
    })
    if (job === currentJob) {
      for (const [ip, result] of Object.entries(results)) currentJob.results[ip] = result
      currentJob.state = 'done'
      currentJob.finishedAt = Date.now()
      logInfo(`Scan for ${currentJob.node} (${currentJob.host}) done: ${summarizeResults(results)}`)
    }
  } catch (error) {
    if (job === currentJob) {
      if (error instanceof ExitIpScanCancelledError || cancelRequested) {
        currentJob.state = 'done'
        currentJob.cancelled = true
        logInfo(`Scan for ${currentJob.node} cancelled`)
      } else {
        currentJob.state = 'error'
        currentJob.error = errorMessage(error)
        logWarn(`Scan for ${currentJob.node} failed`, error)
      }
      currentJob.finishedAt = Date.now()
    }
  } finally {
    if (job === currentJob) cancelRequested = false
    singleScanProc = null
  }
}

export async function cancelExitIpScan(): Promise<ExitIpSnapshot> {
  if (job.state === 'running') {
    cancelRequested = true
    try {
      singleScanProc?.kill()
    } catch {
      // ignore
    }
    if (activeRun) await Promise.race([activeRun, sleep(CANCEL_WAIT_MS)])
  }
  return getExitIpSnapshot()
}

// ---------------------------------------------------------------------------
// 全节点自动扫描 + 自动固定
// ---------------------------------------------------------------------------

export async function scanAllExitIps(request: ExitIpAutoScanRequest): Promise<ExitIpSnapshot> {
  if (isScanBusy()) return getExitIpSnapshot()
  const runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
  const nodes = collectExitIpNodes(runtime)
  const grouped = new Map<string, string[]>()
  for (const node of nodes) {
    if (!node.host) continue
    const list = grouped.get(node.host) ?? []
    list.push(node.name)
    grouped.set(node.host, list)
  }
  const domains: ExitIpAutoDomainResult[] = [...grouped.entries()].map(([host, names]) => ({
    host,
    nodes: names,
    state: 'pending',
    pool: [],
    results: {},
    total: 0,
    done: 0,
    error: '',
    message: '',
    bestIp: '',
    bestDelayMs: null,
    pinned: false,
    source: ''
  }))
  // 默认用通用目标（只看状态码 + CF 拦截），避免默认对所有节点扫真实站点
  const target = normalizeExitIpTarget(request?.target ?? { id: EXIT_IP_GENERIC_TARGET.id })
  const timeoutMs = clampExitIpTimeout(request?.timeoutSeconds) * 1000
  const workers = clampExitIpWorkers(request?.workers)
  const currentJob: ExitIpAutoJob = {
    state: 'running',
    target,
    domains,
    total: domains.length,
    done: 0,
    currentHost: '',
    error: '',
    startedAt: Date.now(),
    finishedAt: null,
    cancelled: false,
    pinnedCount: 0
  }
  autoJob = currentJob
  autoCancelRequested = false
  autoActiveRun = withExitIpLock(() =>
    runAutoScan(currentJob, cloneConfig(runtime), timeoutMs, workers)
  ).catch((error) => {
    logWarn('Auto scan task failed', error)
  })
  logInfo(
    `Auto scan started: ${domains.length} node domain(s) ${domains
      .map((domain) => domain.host)
      .join(', ')}; target ${target.name}`
  )
  return getExitIpSnapshot()
}

async function runAutoScan(
  currentJob: ExitIpAutoJob,
  runtime: Record<string, unknown>,
  timeoutMs: number,
  workers: number
): Promise<void> {
  const previousStore = clonePinStore(await loadExitIpPinStore())
  const store = clonePinStore(previousStore)
  const nodes = collectExitIpNodes(runtime)
  try {
    for (const domain of currentJob.domains) {
      if (autoCancelRequested) break
      const existingMeta = store.items[domain.host]
      const existingIp = store.pins[domain.host] || ''
      if (existingMeta?.source === 'manual' && existingIp) {
        domain.state = 'skipped'
        domain.source = 'manual'
        domain.pinned = true
        domain.bestIp = existingIp
        domain.bestDelayMs = typeof existingMeta.delayMs === 'number' ? existingMeta.delayMs : null
        domain.message = 'manual pin kept (skipped)'
        currentJob.done += 1
        logInfo(`Auto scan ${domain.host}: manual pin ${existingIp} kept; skipped`)
        continue
      }
      domain.state = 'scanning'
      currentJob.currentHost = domain.host
      logInfo(`Auto scan ${domain.host}: discovering exit pool (nodes: ${domain.nodes.join(', ')})`)
      let pool: string[] = []
      try {
        pool = await discoverExitIpPool(domain.host, { shouldStop: () => autoCancelRequested })
      } catch (error) {
        domain.state = 'error'
        domain.error = `DNS discovery failed: ${errorMessage(error)}`
        currentJob.done += 1
        currentJob.currentHost = ''
        logWarn(`Auto scan ${domain.host}: DNS discovery failed`, error)
        continue
      }
      if (autoCancelRequested) break
      if (pool.length === 0) {
        domain.state = 'error'
        domain.error = 'No exit IP found for this domain (DNS queries returned nothing)'
        currentJob.done += 1
        currentJob.currentHost = ''
        logWarn(`Auto scan ${domain.host}: DNS queries returned nothing`)
        continue
      }
      domain.pool = [...pool]
      domain.total = pool.length
      domain.done = 0
      domain.results = {}
      for (const ip of pool) domain.results[ip] = pendingExitIpResult()
      domain.state = 'probing'
      const nodeName = domain.nodes[0] || pickNodeForHost(nodes, undefined, domain.host)
      if (!nodeName || !findExitIpNode(runtime, nodeName)) {
        domain.state = 'error'
        domain.error = 'No runtime node uses this domain'
        currentJob.done += 1
        currentJob.currentHost = ''
        continue
      }
      let results: Record<string, ExitIpProbeResult>
      try {
        results = await probeHostIps({
          host: domain.host,
          nodeName,
          ips: pool,
          runtime,
          target: currentJob.target,
          timeoutMs,
          workers,
          shouldStop: () => autoCancelRequested,
          onResult: (ip, result) => {
            if (autoJob !== currentJob) return
            domain.results[ip] = { ...result }
            domain.done = Math.min(domain.total, domain.done + 1)
          },
          onSpawn: (proc) => {
            autoScanProc = proc
          }
        })
      } catch (error) {
        if (error instanceof ExitIpScanCancelledError) break
        domain.state = 'error'
        domain.error = errorMessage(error)
        currentJob.done += 1
        currentJob.currentHost = ''
        logWarn(`Auto scan ${domain.host}: probing failed`, error)
        continue
      }
      if (autoCancelRequested) break
      for (const [ip, result] of Object.entries(results)) domain.results[ip] = result
      const now = Date.now()
      const best = selectBestExitIp(results)
      domain.state = 'done'
      domain.done = domain.total
      if (best) {
        const prevMeta: ExitIpPinMeta = existingMeta || { source: 'auto' }
        const changed = existingIp !== best.ip
        domain.bestIp = best.ip
        domain.bestDelayMs = best.delayMs
        domain.pinned = true
        domain.source = 'auto'
        domain.message = `pinned ${best.ip} (${best.delayMs} ms)`
        domain.error = ''
        store.pins[domain.host] = best.ip
        store.items[domain.host] = {
          ...prevMeta,
          source: 'auto',
          target: cloneExitIpTarget(currentJob.target),
          node: nodeName,
          delayMs: best.delayMs,
          timeoutSeconds: clampExitIpTimeout(timeoutMs / 1000),
          pinnedAt: changed || !prevMeta.pinnedAt ? now : prevMeta.pinnedAt,
          lastCheckAt: now,
          lastCheckState: 'ok',
          lastCheckDetail: `${currentJob.target.name}: ${best.ip} usable (${best.delayMs} ms)`,
          lastSwitchAt: changed && existingIp ? now : prevMeta.lastSwitchAt || 0,
          lastSwitchFrom: changed && existingIp ? existingIp : prevMeta.lastSwitchFrom || '',
          lastSwitchReason:
            changed && existingIp
              ? `auto scan selected lowest-latency usable IP ${best.ip}`
              : prevMeta.lastSwitchReason || '',
          lastError: '',
          status: 'ok',
          candidates: pool.slice(0, MAX_CANDIDATES_STORED)
        }
        logInfo(
          `Auto scan ${domain.host}: pinned ${best.ip} (${best.delayMs} ms, egress verified) from ${pool.length} candidate(s)`
        )
      } else {
        domain.error = 'No usable exit IP in pool (ok + egress verified)'
        domain.message = 'no usable IP'
        domain.pinned = false
        if (existingIp && existingMeta?.source === 'auto') {
          store.items[domain.host] = {
            ...existingMeta,
            lastCheckAt: now,
            lastCheckState: '',
            lastCheckDetail: 'auto scan found no usable candidate in pool',
            lastError: domain.error,
            status: 'no-usable',
            candidates: pool.slice(0, MAX_CANDIDATES_STORED)
          }
        }
        logWarn(
          `Auto scan ${domain.host}: no usable exit IP in ${pool.length} candidate(s) (${summarizeResults(results)})`
        )
      }
      currentJob.done += 1
      currentJob.currentHost = ''
    }
    if (autoCancelRequested) {
      for (const domain of currentJob.domains) {
        if (domain.state === 'scanning' || domain.state === 'probing') {
          domain.state = 'error'
          domain.error = 'Cancelled'
          domain.message = 'cancelled'
        }
        // 取消时尚未持久化任何新 pin，清掉本次扫描产出的自动固定标记，避免 UI 与磁盘状态矛盾
        if (domain.source === 'auto') {
          domain.pinned = false
          domain.source = ''
          domain.bestIp = ''
          domain.bestDelayMs = null
          if (domain.state === 'done') domain.message = 'cancelled (pins not applied)'
        }
      }
      currentJob.cancelled = true
      currentJob.state = 'done'
      currentJob.finishedAt = Date.now()
      logInfo(
        `Auto scan cancelled (${currentJob.done}/${currentJob.total} domains processed; no pins applied)`
      )
      return
    }
    const pinsChanged = JSON.stringify(previousStore.pins) !== JSON.stringify(store.pins)
    await saveExitIpPinStore(store)
    if (pinsChanged) await reloadWithRollback(previousStore)
    currentJob.pinnedCount = currentJob.domains.filter(
      (domain) => domain.pinned && domain.source === 'auto'
    ).length
    currentJob.state = 'done'
    currentJob.finishedAt = Date.now()
    logInfo(
      `Auto scan done: ${currentJob.done}/${currentJob.total} domains processed, ${currentJob.pinnedCount} auto-pinned${pinsChanged ? ', hosts hot-reloaded' : ''}`
    )
  } catch (error) {
    if (error instanceof ExitIpScanCancelledError || autoCancelRequested) {
      currentJob.cancelled = true
      currentJob.state = 'done'
      currentJob.error = ''
      logInfo('Auto scan cancelled')
    } else {
      currentJob.state = 'error'
      currentJob.error = errorMessage(error)
      logWarn('Auto scan failed', error)
    }
    currentJob.finishedAt = Date.now()
  } finally {
    autoScanProc = null
  }
}

export async function cancelExitIpAutoScan(): Promise<ExitIpSnapshot> {
  if (autoJob.state === 'running') {
    autoCancelRequested = true
    try {
      autoScanProc?.kill()
    } catch {
      // ignore
    }
    if (autoActiveRun) await Promise.race([autoActiveRun, sleep(CANCEL_WAIT_MS)])
  }
  return getExitIpSnapshot()
}

// ---------------------------------------------------------------------------
// 定时巡检 + 自动切换
// ---------------------------------------------------------------------------

/** 巡检轮次（已持有互斥锁）。返回本轮结果摘要。 */
async function runPatrolRoundLocked(): Promise<string> {
  const store = await loadExitIpPinStore()
  if (!store.auto.enabled) return 'auto mode disabled'
  const previous = clonePinStore(store)
  const autoHosts = Object.keys(store.pins).filter((host) => store.items[host]?.source === 'auto')
  if (autoHosts.length === 0) {
    const now = Date.now()
    store.auto.lastRunAt = now
    store.auto.lastResult = 'no auto pins'
    await saveExitIpPinStore(store)
    logInfo('Patrol: no auto-pinned hosts to check')
    return 'no auto pins'
  }
  let runtime: Record<string, unknown> = {}
  try {
    runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
  } catch (error) {
    logWarn('Patrol: failed to read runtime config', error)
  }
  const nodes = collectExitIpNodes(runtime)
  let kept = 0
  let switched = 0
  let noUsable = 0
  let errors = 0
  const switchedHosts: string[] = []

  for (const host of autoHosts) {
    const pinnedIp = store.pins[host]
    const meta: ExitIpPinMeta = store.items[host] || { source: 'auto' }
    if (!pinnedIp) continue
    const target = meta.target ? cloneExitIpTarget(meta.target) : normalizeExitIpTarget(undefined)
    const timeoutSeconds = clampExitIpTimeout(meta.timeoutSeconds)
    const timeoutMs = timeoutSeconds * 1000
    const nodeName = pickNodeForHost(nodes, meta.node, host)
    if (!nodeName) {
      const msg = 'No runtime node uses this domain'
      store.items[host] = {
        ...meta,
        source: 'auto',
        lastCheckAt: Date.now(),
        lastCheckState: '',
        lastCheckDetail: msg,
        lastError: msg,
        status: 'error'
      }
      errors += 1
      logWarn(`Patrol ${host}: ${msg}; keeping pin ${pinnedIp}`)
      continue
    }
    try {
      logInfo(`Patrol ${host}: checking pinned ${pinnedIp} with target ${target.name}`)
      const firstMap = await probeHostIps({
        host,
        nodeName,
        ips: [pinnedIp],
        runtime,
        target,
        timeoutMs,
        workers: 1,
        shouldStop: () => false,
        onSpawn: (proc) => {
          patrolScanProc = proc
        }
      })
      const firstCheck = firstMap[pinnedIp] || pendingExitIpResult()
      let lastCheck = firstCheck
      let decision = decideExitIpPatrol({ pinnedIp, firstCheck })
      if (decision.action === 'confirm') {
        logInfo(
          `Patrol ${host}: pinned ${pinnedIp} is ${firstCheck.state} (${firstCheck.error || firstCheck.detail || 'no detail'}); confirming once`
        )
        const confirmMap = await probeHostIps({
          host,
          nodeName,
          ips: [pinnedIp],
          runtime,
          target,
          timeoutMs,
          workers: 1,
          shouldStop: () => false
        })
        const confirmCheck = confirmMap[pinnedIp] || pendingExitIpResult()
        lastCheck = confirmCheck
        decision = decideExitIpPatrol({ pinnedIp, firstCheck, confirmCheck })
        logInfo(
          `Patrol ${host}: confirmation probe for ${pinnedIp}: ${describeProbeResult(confirmCheck)}`
        )
        if (decision.action === 'rescan') {
          const cached = (meta.candidates || []).filter((ip) => ip !== pinnedIp)
          let cachedResults: Record<string, ExitIpProbeResult> = {}
          if (cached.length > 0) {
            logInfo(`Patrol ${host}: probing ${cached.length} cached candidate(s)`)
            cachedResults = await probeHostIps({
              host,
              nodeName,
              ips: cached,
              runtime,
              target,
              timeoutMs,
              workers: clampExitIpWorkers(undefined),
              shouldStop: () => false
            })
          }
          decision = decideExitIpPatrol({ pinnedIp, firstCheck, confirmCheck, cachedResults })
          if (decision.action === 'switch') {
            const usable = selectBestExitIp(cachedResults, { excludeIps: [pinnedIp] })
            if (usable) decision = { ...decision, ip: usable.ip, delayMs: usable.delayMs }
          }
          if (decision.action === 'rescan') {
            logInfo(`Patrol ${host}: no usable cached candidate; re-discovering exit IP pool`)
            let freshPool: string[] = []
            try {
              freshPool = await discoverExitIpPool(host)
            } catch (error) {
              logWarn(`Patrol ${host}: DNS re-discovery failed`, error)
            }
            const freshIps = freshPool.filter((ip) => ip !== pinnedIp)
            let refreshedResults: Record<string, ExitIpProbeResult> = {}
            if (freshIps.length > 0) {
              logInfo(`Patrol ${host}: probing ${freshIps.length} re-discovered candidate(s)`)
              refreshedResults = await probeHostIps({
                host,
                nodeName,
                ips: freshIps,
                runtime,
                target,
                timeoutMs,
                workers: clampExitIpWorkers(undefined),
                shouldStop: () => false
              })
            }
            decision = decideExitIpPatrol({
              pinnedIp,
              firstCheck,
              confirmCheck,
              cachedResults,
              refreshedResults
            })
            if (freshPool.length > 0) {
              meta.candidates = [...new Set([...freshPool, ...(meta.candidates || [])])].slice(
                0,
                MAX_CANDIDATES_STORED
              )
            }
          }
        }
      }
      const checkTime = Date.now()
      if (decision.action === 'keep') {
        store.items[host] = {
          ...meta,
          source: 'auto',
          target: cloneExitIpTarget(target),
          node: nodeName,
          timeoutSeconds,
          delayMs:
            typeof lastCheck.delayMs === 'number' ? lastCheck.delayMs : (meta.delayMs ?? null),
          lastCheckAt: checkTime,
          lastCheckState: lastCheck.state,
          lastCheckDetail: describeProbeResult(lastCheck),
          lastError: '',
          status: 'ok'
        }
        kept += 1
        logInfo(`Patrol ${host}: pinned ${pinnedIp} still usable (${lastCheck.delayMs ?? '?'} ms)`)
      } else if (decision.action === 'switch' && decision.ip) {
        const newIp = decision.ip
        const prevMeta = store.items[host] || meta
        const candidates = new Set<string>(prevMeta.candidates || [])
        candidates.add(newIp)
        candidates.add(pinnedIp)
        store.pins[host] = newIp
        store.items[host] = {
          ...prevMeta,
          source: 'auto',
          target: cloneExitIpTarget(target),
          node: nodeName,
          timeoutSeconds,
          delayMs: decision.delayMs ?? null,
          pinnedAt: checkTime,
          lastCheckAt: checkTime,
          lastCheckState: lastCheck.state,
          lastCheckDetail: `${describeProbeResult(lastCheck)} → switched to ${newIp} (verified ok)`,
          lastSwitchAt: checkTime,
          lastSwitchFrom: pinnedIp,
          lastSwitchReason: decision.reason,
          lastError: '',
          status: 'ok',
          candidates: [...candidates].slice(0, MAX_CANDIDATES_STORED)
        }
        switched += 1
        switchedHosts.push(host)
        logWarn(`Patrol ${host}: switched ${pinnedIp} -> ${newIp} (${decision.reason})`)
      } else {
        noUsable += 1
        store.items[host] = {
          ...meta,
          source: 'auto',
          target: cloneExitIpTarget(target),
          node: nodeName,
          timeoutSeconds,
          lastCheckAt: checkTime,
          lastCheckState: lastCheck.state,
          lastCheckDetail: describeProbeResult(lastCheck),
          lastError: decision.reason || 'No usable exit IP',
          status: 'no-usable'
        }
        logWarn(
          `Patrol ${host}: no usable replacement for ${pinnedIp}; keeping pin and retrying next round (${decision.reason})`
        )
      }
    } catch (error) {
      errors += 1
      const msg = errorMessage(error)
      store.items[host] = {
        ...meta,
        source: 'auto',
        lastCheckAt: Date.now(),
        lastError: msg,
        status: 'error'
      }
      logWarn(`Patrol ${host}: check failed`, error)
    }
  }

  const finishedAt = Date.now()
  const summary = `checked ${autoHosts.length} auto pin(s): keep ${kept}, switched ${switched}, no usable ${noUsable}, errors ${errors}`
  store.auto.lastRunAt = finishedAt
  store.auto.lastResult = summary
  await saveExitIpPinStore(store)
  if (switched > 0) {
    try {
      await reloadWithRollback(previous)
      logInfo(`Patrol: hot-reloaded core after switching ${switchedHosts.join(', ')}`)
    } catch (error) {
      const text = `${summary}; reload failed: ${errorMessage(error)}`
      const rolled = clonePinStore(previous)
      rolled.auto.lastRunAt = finishedAt
      rolled.auto.lastResult = text
      try {
        await saveExitIpPinStore(rolled)
      } catch {
        // ignore
      }
      logWarn('Patrol: hot reload failed after switches; pins rolled back', error)
      return text
    }
  }
  logInfo(`Patrol finished: ${summary}`)
  return summary
}

async function runPatrol(trigger: 'timer' | 'manual'): Promise<void> {
  if (trigger === 'timer') nextPatrolAt = 0
  if (patrolRunning || lockBusy || isScanBusy()) {
    logInfo(`Patrol (${trigger}) skipped: another exit IP operation is running`)
    if (trigger === 'timer') scheduleAutoPatrol()
    return
  }
  patrolRunning = true
  try {
    const summary = await withExitIpLock(() => runPatrolRoundLocked())
    logInfo(`Patrol (${trigger}) completed: ${summary}`)
  } catch (error) {
    logWarn(`Patrol (${trigger}) failed`, error)
    try {
      const store = await loadExitIpPinStore()
      store.auto.lastRunAt = Date.now()
      store.auto.lastResult = `error: ${errorMessage(error)}`
      await saveExitIpPinStore(store)
    } catch {
      // ignore
    }
  } finally {
    patrolRunning = false
    patrolScanProc = null
    if (trigger === 'timer') scheduleAutoPatrol()
  }
}

function scheduleAutoPatrol(): void {
  if (autoTimer) {
    clearTimeout(autoTimer)
    autoTimer = null
  }
  nextPatrolAt = 0
  const generation = ++scheduleGeneration
  void (async () => {
    let store: ExitIpPinStore
    try {
      store = await loadExitIpPinStore()
    } catch {
      return
    }
    // 异步读取期间若已有新的调度请求，丢弃本次，避免泄漏/重复定时器
    if (generation !== scheduleGeneration) return
    if (!store.auto.enabled) return
    const intervalMs = clampExitIpIntervalMinutes(store.auto.intervalMinutes) * 60_000
    nextPatrolAt = Date.now() + intervalMs
    autoTimer = setTimeout(() => {
      autoTimer = null
      void runPatrol('timer')
    }, intervalMs)
    autoTimer.unref?.()
  })()
}

export async function initExitIpAutoScheduler(): Promise<void> {
  if (schedulerStarted) {
    scheduleAutoPatrol()
    return
  }
  schedulerStarted = true
  const store = await loadExitIpPinStore()
  scheduleAutoPatrol()
  logInfo(
    store.auto.enabled
      ? `Auto patrol scheduler started (every ${store.auto.intervalMinutes} min)`
      : 'Auto patrol scheduler idle (auto mode disabled)'
  )
}

export async function setExitIpAuto(request: ExitIpSetAutoRequest): Promise<ExitIpSnapshot> {
  return withExitIpLock(async () => {
    const store = await loadExitIpPinStore()
    const enabled = typeof request?.enabled === 'boolean' ? request.enabled : store.auto.enabled
    const intervalMinutes =
      request?.intervalMinutes === undefined
        ? store.auto.intervalMinutes
        : clampExitIpIntervalMinutes(request.intervalMinutes)
    if (enabled === store.auto.enabled && intervalMinutes === store.auto.intervalMinutes) {
      return getExitIpSnapshot()
    }
    store.auto = { ...store.auto, enabled, intervalMinutes }
    await saveExitIpPinStore(store)
    scheduleAutoPatrol()
    logInfo(`Auto patrol ${enabled ? `enabled (every ${intervalMinutes} min)` : 'disabled'}`)
    return getExitIpSnapshot()
  })
}

export async function patrolExitIpsNow(): Promise<ExitIpSnapshot> {
  if (patrolRunning || isScanBusy()) return getExitIpSnapshot()
  const store = await loadExitIpPinStore()
  if (!store.auto.enabled) return getExitIpSnapshot()
  void runPatrol('manual')
  return getExitIpSnapshot()
}

// ---------------------------------------------------------------------------
// 自定义预设 & 快捷生成
// ---------------------------------------------------------------------------

export async function saveExitIpPreset(request: ExitIpPresetInput): Promise<ExitIpSnapshot> {
  const current = await loadExitIpPresets()
  const { presets, preset } = upsertExitIpPresetList(current, request)
  if (presets.length > EXIT_IP_MAX_PRESETS) {
    throw new Error(`Too many presets (maximum ${EXIT_IP_MAX_PRESETS})`)
  }
  await saveExitIpPresets(presets)
  logInfo(`Saved custom preset "${preset.name}" (${preset.id})`)
  return getExitIpSnapshot()
}

export async function deleteExitIpPreset(
  request: ExitIpPresetDeleteRequest
): Promise<ExitIpSnapshot> {
  const id = typeof request?.id === 'string' ? request.id.trim() : ''
  if (!id) return getExitIpSnapshot()
  const current = await loadExitIpPresets()
  const next = current.filter((preset: ExitIpCustomPreset) => preset.id !== id)
  if (next.length === current.length) return getExitIpSnapshot()
  await saveExitIpPresets(next)
  logInfo(`Deleted custom preset ${id}`)
  return getExitIpSnapshot()
}

export async function inspectExitIpTarget(
  request: ExitIpInspectRequest
): Promise<ExitIpTargetInspectResult> {
  const url = typeof request?.url === 'string' ? request.url.trim() : ''
  if (!isExitIpHttpUrl(url)) throw new Error('Please enter a valid http(s) URL')
  const timeoutMs = clampExitIpTimeout(request?.timeoutSeconds ?? EXIT_IP_DEFAULT_TIMEOUT_S) * 1000
  let port = 0
  try {
    port = await getMixedPort()
    if (port > 0 && !(await isTcpPortOpen(port, 400))) port = 0
  } catch {
    port = 0
  }
  logInfo(`Inspecting target ${url} via ${port > 0 ? `mixed port ${port}` : 'direct connection'}`)
  return inspectExitIpTargetUrl(url, { port, timeoutMs })
}

// ---------------------------------------------------------------------------
// 手动固定 / 取消固定（沿用 hosts + 热重载 + Selector 快照恢复 + 失败回滚）
// ---------------------------------------------------------------------------

function selectorSnapshot(proxies: Record<string, RawApiProxy>): Record<string, string> {
  const snapshot: Record<string, string> = {}
  for (const [name, data] of Object.entries(proxies)) {
    if (data?.type === 'Selector' && typeof data.now === 'string' && data.now) {
      snapshot[name] = data.now
    }
  }
  return snapshot
}

async function restoreSelectors(snapshot: Record<string, string>): Promise<void> {
  if (Object.keys(snapshot).length === 0) return
  const current = await fetchApiProxies()
  for (const [group, wanted] of Object.entries(snapshot)) {
    if (current[group]?.now === wanted) continue
    try {
      await mihomoChangeProxy(group, wanted)
    } catch (error) {
      logWarn(`Failed to restore selector "${group}" to "${wanted}"`, error)
    }
  }
}

async function reloadWithRollback(previousStore: ExitIpPinStore): Promise<void> {
  const snapshot = selectorSnapshot(await fetchApiProxies())
  try {
    await mihomoHotReloadConfig()
  } catch (error) {
    try {
      await saveExitIpPinStore(previousStore)
      await mihomoHotReloadConfig()
    } catch (rollbackError) {
      logWarn('Failed to roll back exit IP pins after reload error', rollbackError)
    }
    throw new Error(`Failed to reload core config: ${errorMessage(error)}`)
  }
  await restoreSelectors(snapshot)
  egressCache = { port: 0, at: 0, ip: '' }
}

export async function pinExitIp(request: ExitIpPinRequest): Promise<ExitIpSnapshot> {
  if (isScanBusy()) throw new Error('Exit IP scan is running; wait for it to finish')
  const host = normalizeHost(request?.host)
  const ip = normalizeIpv4(request?.ip)
  return withExitIpLock(async () => {
    if (isScanBusy()) throw new Error('Exit IP scan is running; wait for it to finish')
    const before = await loadExitIpPinStore()
    const existing = before.items[host]
    const target = request?.target ? normalizeExitIpTarget(request.target) : existing?.target
    const delayMs =
      typeof request?.delayMs === 'number' &&
      Number.isFinite(request.delayMs) &&
      request.delayMs >= 0
        ? Math.min(3_600_000, Math.round(request.delayMs))
        : (existing?.delayMs ?? null)
    const pinsChanged = before.pins[host] !== ip
    const alreadyManual = (existing?.source || 'manual') === 'manual'
    const targetChanged = Boolean(
      request?.target &&
      target &&
      JSON.stringify(target) !== JSON.stringify(existing?.target ?? null)
    )
    const delayChanged = request?.delayMs !== undefined && (existing?.delayMs ?? null) !== delayMs
    if (!pinsChanged && alreadyManual && !targetChanged && !delayChanged) {
      return getExitIpSnapshot()
    }
    const previousIp = before.pins[host] || ''
    const store = clonePinStore(before)
    const now = Date.now()
    store.pins[host] = ip
    store.items[host] = {
      ...(existing || {}),
      source: 'manual',
      target: target ? cloneExitIpTarget(target) : existing?.target,
      pinnedAt: !pinsChanged && existing?.pinnedAt ? existing.pinnedAt : now,
      delayMs,
      // 换成新的手动 IP 后，旧 IP 的检查/切换结果不再适用
      lastCheckAt: pinsChanged ? 0 : existing?.lastCheckAt || 0,
      lastCheckState: pinsChanged ? '' : existing?.lastCheckState || '',
      lastCheckDetail: pinsChanged ? 'manual pin' : existing?.lastCheckDetail || '',
      lastSwitchAt: pinsChanged && previousIp ? now : existing?.lastSwitchAt || 0,
      lastSwitchFrom: pinsChanged && previousIp ? previousIp : existing?.lastSwitchFrom || '',
      lastSwitchReason: pinsChanged && previousIp ? 'manual pin' : existing?.lastSwitchReason || '',
      lastError: '',
      status: 'ok'
    }
    await saveExitIpPinStore(store)
    if (pinsChanged) await reloadWithRollback(before)
    logInfo(`Pinned ${host} -> ${ip} (manual)`)
    return getExitIpSnapshot()
  })
}

export async function unpinExitIp(request: ExitIpUnpinRequest): Promise<ExitIpSnapshot> {
  if (isScanBusy()) throw new Error('Exit IP scan is running; wait for it to finish')
  return withExitIpLock(async () => {
    if (isScanBusy()) throw new Error('Exit IP scan is running; wait for it to finish')
    const before = await loadExitIpPinStore()
    const store = clonePinStore(before)
    if (request?.all) {
      store.pins = {}
      store.items = {}
    } else {
      const host = normalizeHost(request?.host)
      if (!(host in store.pins)) return getExitIpSnapshot()
      delete store.pins[host]
      delete store.items[host]
    }
    if (Object.keys(store.pins).length === Object.keys(before.pins).length) {
      return getExitIpSnapshot()
    }
    await saveExitIpPinStore(store)
    await reloadWithRollback(before)
    logInfo(request?.all ? 'Cleared all exit IP pins' : `Removed exit IP pin for ${request?.host}`)
    return getExitIpSnapshot()
  })
}
