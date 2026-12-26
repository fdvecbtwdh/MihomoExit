// 起一个临时 mihomo 核心：为每个候选出口 IP 克隆节点 + 本地 mixed 监听端口，并行探测后清理。
import { spawn, type ChildProcess } from 'child_process'
import { closeSync, existsSync, openSync } from 'fs'
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import net from 'net'
import os from 'os'
import path from 'path'
import type { ExitIpProbeResult } from '../../shared/exitIp'
import { stringify } from '../utils/yaml'

const GEO_FILES = [
  'country.mmdb',
  'geoip.metadb',
  'geoip.dat',
  'geosite.dat',
  'ASN.mmdb',
  'BundleMRS.7z',
  'Model.bin'
]
const TMP_PREFIX = 'clash-party-exit-ip-'
const STARTUP_TIMEOUT_MS = 10_000
const PROBE_TIMEOUT_CAP_MS = 30_000

export async function freeTcpPorts(count: number): Promise<number[]> {
  const servers: net.Server[] = []
  const ports: number[] = []
  try {
    for (let i = 0; i < Math.max(0, count); i++) {
      const server = net.createServer()
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Failed to allocate local port')
      ports.push(address.port)
      servers.push(server)
    }
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve())
          })
      )
    )
  }
  return ports
}

export function isTcpPortOpen(port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = (open: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function linkGeoFiles(geoSourceDir: string, tmpDir: string): Promise<void> {
  for (const name of GEO_FILES) {
    const source = path.join(geoSourceDir, name)
    if (!existsSync(source)) continue
    const target = path.join(tmpDir, name)
    try {
      await link(source, target)
    } catch {
      try {
        await copyFile(source, target)
      } catch {
        // 非关键文件复制失败不阻塞（mihomo 会按需报错）
      }
    }
  }
}

async function readLogTail(logPath: string, limit = 400): Promise<string> {
  try {
    const text = await readFile(logPath, 'utf8')
    return text.replace(/\s+/g, ' ').trim().slice(-limit)
  } catch {
    return ''
  }
}

async function terminateChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null || proc.killed) return
  try {
    proc.kill()
  } catch {
    // ignore
  }
  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // ignore
      }
      setTimeout(finish, 500)
    }, 2000)
    proc.once('exit', finish)
  })
}

export interface TempCoreProbeOptions {
  config: Record<string, unknown>
  ports: number[]
  corePath: string
  geoSourceDir: string
  probe: (port: number) => Promise<ExitIpProbeResult>
  shouldStop: () => boolean
  concurrency: number
  onResult?: (port: number, result: ExitIpProbeResult) => void
  onSpawn?: (proc: ChildProcess | null) => void
  startupTimeoutMs?: number
}

export class ExitIpScanCancelledError extends Error {
  constructor() {
    super('Scan cancelled')
    this.name = 'ExitIpScanCancelledError'
  }
}

/** 启动临时核心并并行探测各监听端口；返回 port → 结果。取消时抛 ExitIpScanCancelledError。 */
export async function runTempCoreProbes(
  options: TempCoreProbeOptions
): Promise<Map<number, ExitIpProbeResult>> {
  const { config, ports, corePath, geoSourceDir, probe, shouldStop, concurrency, onResult } =
    options
  const results = new Map<number, ExitIpProbeResult>()
  if (ports.length === 0) return results
  if (!existsSync(corePath)) throw new Error(`Core executable not found: ${corePath}`)

  let tmpDir = ''
  let proc: ChildProcess | null = null
  let logFd: number | null = null
  let logPath = ''
  try {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), TMP_PREFIX))
    await linkGeoFiles(geoSourceDir, tmpDir)
    const configPath = path.join(tmpDir, 'config.yaml')
    await writeFile(configPath, stringify(config), 'utf8')
    logPath = path.join(tmpDir, 'core.log')
    logFd = openSync(logPath, 'a')
    proc = spawn(corePath, ['-d', tmpDir, '-f', configPath], {
      windowsHide: true,
      stdio: ['ignore', logFd, logFd]
    })
    options.onSpawn?.(proc)

    const deadline = Date.now() + (options.startupTimeoutMs ?? STARTUP_TIMEOUT_MS)
    let ready = false
    while (Date.now() < deadline) {
      if (shouldStop()) throw new ExitIpScanCancelledError()
      if (proc.exitCode !== null) {
        const tail = await readLogTail(logPath)
        throw new Error(
          `Temporary core exited early (code ${proc.exitCode ?? 'unknown'})${tail ? `: ${tail}` : ''}`
        )
      }
      const states = await Promise.all(ports.map((port) => isTcpPortOpen(port)))
      if (states.every(Boolean)) {
        ready = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!ready) {
      const tail = await readLogTail(logPath)
      throw new Error(`Temporary core listeners not ready${tail ? `: ${tail}` : ''}`)
    }
    if (shouldStop()) throw new ExitIpScanCancelledError()

    let nextIndex = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (shouldStop()) return
        const index = nextIndex
        nextIndex += 1
        if (index >= ports.length) return
        const port = ports[index]
        let result: ExitIpProbeResult
        try {
          result = await probe(port)
        } catch (error) {
          result = {
            state: 'failed',
            ok: false,
            status: null,
            delayMs: null,
            error:
              error instanceof Error
                ? `${error.name}: ${error.message}`.slice(0, 160)
                : String(error),
            detail: '',
            egressIp: '',
            egressOk: false
          }
        }
        results.set(port, result)
        if (!shouldStop()) {
          try {
            onResult?.(port, result)
          } catch {
            // 回调异常不影响探测
          }
        }
      }
    }
    const workerCount = Math.max(1, Math.min(Math.floor(concurrency), ports.length))
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
    if (shouldStop()) throw new ExitIpScanCancelledError()
    return results
  } finally {
    options.onSpawn?.(null)
    await terminateChild(proc)
    if (logFd !== null) {
      try {
        closeSync(logFd)
      } catch {
        // ignore
      }
    }
    if (tmpDir) {
      try {
        await mkdir(tmpDir, { recursive: true })
        await rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
      } catch {
        // 临时目录清理失败不影响结果
      }
    }
  }
}

export { PROBE_TIMEOUT_CAP_MS }
