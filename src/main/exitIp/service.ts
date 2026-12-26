// 出口 IP 选择的 IPC 服务：状态快照、扫描任务（临时核心并行探测）、固定/取消固定（hosts + 热重载）。
import type { ChildProcess } from 'child_process'
import {
  EXIT_IP_EHENTAI_TARGET,
  clampExitIpTimeout,
  clampExitIpWorkers,
  normalizeExitIpTarget,
  type ExitIpGroupView,
  type ExitIpJob,
  type ExitIpNodeView,
  type ExitIpPinRequest,
  type ExitIpPinView,
  type ExitIpScanRequest,
  type ExitIpSnapshot,
  type ExitIpUnpinRequest
} from '../../shared/exitIp'
import { getAppConfig } from '../config'
import { getRuntimeConfig } from '../core/factory'
import { getAxios, mihomoChangeProxy, mihomoHotReloadConfig } from '../core/mihomoApi'
import { mihomoCorePath, mihomoWorkDir } from '../utils/dirs'
import { createLogger } from '../utils/logger'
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
import { loadExitIpPins, saveExitIpPins } from './pins'
import { fetchExitIpViaProxy, pendingExitIpResult, probeExitIpCandidate } from './probe'
import { ExitIpScanCancelledError, freeTcpPorts, runTempCoreProbes } from './runner'

const logger = createLogger('ExitIp')
const EGRESS_CACHE_TTL_MS = 10_000
const CANCEL_WAIT_MS = 2000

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
    target: { ...EXIT_IP_EHENTAI_TARGET }
  }
}

let job: ExitIpJob = createIdleJob()
let cancelRequested = false
let scanProc: ChildProcess | null = null
let activeRun: Promise<void> | null = null
let egressCache: { port: number; at: number; ip: string } = { port: 0, at: 0, ip: '' }

process.once('exit', () => {
  try {
    scanProc?.kill()
  } catch {
    // ignore
  }
})

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  return String(error)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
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
  groups: ExitIpGroupView[],
  nodes: ExitIpNodeView[],
  mixedPort: number
): Promise<ExitIpPinView[]> {
  const pins = await loadExitIpPins()
  const entries = Object.entries(pins)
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
    return {
      host,
      ip,
      active,
      egressIp: usedBy.length > 0 ? egressIp : '',
      usedBy
    }
  })
}

function cloneJob(source: ExitIpJob): ExitIpJob {
  return {
    ...source,
    pool: [...source.pool],
    results: Object.fromEntries(
      Object.entries(source.results).map(([ip, result]) => [ip, { ...result }])
    ),
    target: {
      ...source.target,
      bannedKeywords: [...source.target.bannedKeywords],
      okKeywords: [...source.target.okKeywords],
      blockedKeywords: [...source.target.blockedKeywords]
    }
  }
}

export async function getExitIpSnapshot(): Promise<ExitIpSnapshot> {
  let runtime: Record<string, unknown> = {}
  try {
    runtime = (await getRuntimeConfig()) as unknown as Record<string, unknown>
  } catch (error) {
    logger.warn('Failed to read runtime config', error)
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
  const pins = await buildPinViews(groups, nodes, mixedPort)
  return {
    job: cloneJob(job),
    pins,
    nodes,
    groups,
    defaultNode,
    mixedPort
  }
}

export async function scanExitIp(request: ExitIpScanRequest): Promise<ExitIpSnapshot> {
  const nodeName = String(request?.node || '').trim()
  if (job.state === 'running') return getExitIpSnapshot()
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
  activeRun = runScan(currentJob, cloneConfig(runtime), timeoutMs, workers)
  logger.info(`Scanning exit IP pool for ${nodeName} (${node.host}) with target ${target.name}`)
  return getExitIpSnapshot()
}

async function runScan(
  currentJob: ExitIpJob,
  runtime: Record<string, unknown>,
  timeoutMs: number,
  workers: number
): Promise<void> {
  try {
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
    const ports = await freeTcpPorts(pool.length)
    if (cancelRequested) throw new ExitIpScanCancelledError()
    const config = buildExitIpProbeConfig(runtime, currentJob.node, pool, ports)
    const { core = 'mihomo' } = await getAppConfig()
    const corePath = mihomoCorePath(core)
    const ipByPort = new Map<number, string>(ports.map((port, index) => [port, pool[index]]))
    await runTempCoreProbes({
      config,
      ports,
      corePath,
      geoSourceDir: mihomoWorkDir(),
      concurrency: workers,
      shouldStop: () => cancelRequested,
      probe: async (port) => {
        const expectedIp = ipByPort.get(port) ?? ''
        return probeExitIpCandidate(port, expectedIp, currentJob.target, timeoutMs)
      },
      onResult: (port, result) => {
        const ip = ipByPort.get(port)
        if (!ip || job !== currentJob) return
        currentJob.results[ip] = result
        currentJob.done = Math.min(currentJob.total, currentJob.done + 1)
      },
      onSpawn: (proc) => {
        scanProc = proc
      }
    })
    if (job === currentJob) {
      currentJob.state = 'done'
      currentJob.finishedAt = Date.now()
    }
  } catch (error) {
    if (job === currentJob) {
      if (error instanceof ExitIpScanCancelledError || cancelRequested) {
        currentJob.state = 'done'
        currentJob.cancelled = true
      } else {
        currentJob.state = 'error'
        currentJob.error = errorMessage(error)
      }
      currentJob.finishedAt = Date.now()
      logger.warn('Exit IP scan failed', error)
    }
  } finally {
    if (job === currentJob) cancelRequested = false
    scanProc = null
  }
}

export async function cancelExitIpScan(): Promise<ExitIpSnapshot> {
  if (job.state === 'running') {
    cancelRequested = true
    try {
      scanProc?.kill()
    } catch {
      // ignore
    }
    if (activeRun) await Promise.race([activeRun, sleep(CANCEL_WAIT_MS)])
  }
  return getExitIpSnapshot()
}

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
      logger.warn(`Failed to restore selector "${group}" to "${wanted}"`, error)
    }
  }
}

async function reloadWithRollback(rollbackPins: Record<string, string>): Promise<void> {
  const snapshot = selectorSnapshot(await fetchApiProxies())
  try {
    await mihomoHotReloadConfig()
  } catch (error) {
    try {
      await saveExitIpPins(rollbackPins)
      await mihomoHotReloadConfig()
    } catch (rollbackError) {
      logger.warn('Failed to roll back exit IP pins after reload error', rollbackError)
    }
    throw new Error(`Failed to reload core config: ${errorMessage(error)}`)
  }
  await restoreSelectors(snapshot)
  egressCache = { port: 0, at: 0, ip: '' }
}

export async function pinExitIp(request: ExitIpPinRequest): Promise<ExitIpSnapshot> {
  if (job.state === 'running') throw new Error('Exit IP scan is running; wait for it to finish')
  const host = normalizeHost(request?.host)
  const ip = normalizeIpv4(request?.ip)
  const before = await loadExitIpPins()
  if (before[host] === ip) return getExitIpSnapshot()
  await saveExitIpPins({ ...before, [host]: ip })
  await reloadWithRollback(before)
  logger.info(`Pinned ${host} -> ${ip}`)
  return getExitIpSnapshot()
}

export async function unpinExitIp(request: ExitIpUnpinRequest): Promise<ExitIpSnapshot> {
  if (job.state === 'running') throw new Error('Exit IP scan is running; wait for it to finish')
  const before = await loadExitIpPins()
  let after: Record<string, string>
  if (request?.all) {
    after = {}
  } else {
    const host = normalizeHost(request?.host)
    if (!(host in before)) return getExitIpSnapshot()
    after = { ...before }
    delete after[host]
  }
  if (Object.keys(after).length === Object.keys(before).length) return getExitIpSnapshot()
  await saveExitIpPins(after)
  await reloadWithRollback(before)
  logger.info(
    request?.all ? 'Cleared all exit IP pins' : `Removed exit IP pin for ${request?.host}`
  )
  return getExitIpSnapshot()
}
