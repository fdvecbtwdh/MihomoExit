// 出口 IP 池发现：alidns DoH 找权威 NS 的 IP → UDP 直查这些 NS 的 53 端口轮询收集 A 记录，
// 不足 2 个时用 DoH 递归查询补充。算法与原型 Ehentai-Node-Checker/egress.py 一致。
import { randomInt } from 'crypto'
import dgram from 'dgram'
import { isIP } from 'net'
import axios from 'axios'
import { normalizeHost } from './config'

export const EXIT_IP_DOH_URL = 'https://dns.alidns.com/resolve'
export const EXIT_IP_NS_BOOTSTRAP_NAMES = ['vip7.alidns.com', 'vip8.alidns.com']

const DNS_TYPE_A = 1
const DNS_TYPE_NS = 2
const DNS_TYPE_CNAME = 5
const DNS_QUERY_COUNT = 80
const DNS_TOTAL_TIMEOUT_MS = 10_000
const DNS_PER_QUERY_TIMEOUT_MS = 500
const DOH_TIMEOUT_MS = 4_000
const DOH_FALLBACK_ATTEMPTS = 3
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface DnsAnswer {
  name: string
  type: number
  class: number
  ttl: number
  data: string
}

export interface DnsResponse {
  id: number
  flags: number
  questions: { name: string; type: number; class: number }[]
  answers: DnsAnswer[]
}

export function encodeDnsName(name: string): Buffer {
  const host = String(name || '')
    .trim()
    .replace(/\.$/, '')
  if (!host) throw new Error('empty dns name')
  const chunks: Buffer[] = []
  for (const label of host.split('.')) {
    if (!label) throw new Error('empty dns label')
    const raw = Buffer.from(label, 'ascii')
    if (raw.length > 63) throw new Error('dns label too long')
    chunks.push(Buffer.from([raw.length]), raw)
  }
  chunks.push(Buffer.from([0]))
  return Buffer.concat(chunks)
}

export function buildDnsQuery(name: string, qtype = DNS_TYPE_A, qid = 0): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(qid & 0xffff, 0)
  header.writeUInt16BE(0x0100, 2)
  header.writeUInt16BE(1, 4)
  const tail = Buffer.alloc(4)
  tail.writeUInt16BE(qtype, 0)
  tail.writeUInt16BE(1, 2)
  return Buffer.concat([header, encodeDnsName(name), tail])
}

export function decodeDnsName(data: Buffer, start: number): { name: string; offset: number } {
  const labels: string[] = []
  let offset = start
  let endOffset: number | null = null
  let jumped = false
  const seen = new Set<number>()
  for (;;) {
    if (offset >= data.length) throw new Error('dns name truncated')
    const length = data[offset]
    if (length === 0) {
      offset += 1
      break
    }
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= data.length) throw new Error('dns pointer truncated')
      const pointer = ((length & 0x3f) << 8) | data[offset + 1]
      if (!jumped) endOffset = offset + 2
      if (pointer >= data.length || seen.has(pointer)) throw new Error('dns pointer invalid')
      seen.add(pointer)
      offset = pointer
      jumped = true
      continue
    }
    if (length & 0xc0) throw new Error('dns label invalid')
    offset += 1
    if (offset + length > data.length) throw new Error('dns label truncated')
    labels.push(data.subarray(offset, offset + length).toString('latin1'))
    offset += length
  }
  return { name: labels.join('.'), offset: endOffset ?? offset }
}

export function parseDnsResponse(data: Buffer): DnsResponse {
  if (!Buffer.isBuffer(data) || data.length < 12) throw new Error('dns response too short')
  const id = data.readUInt16BE(0)
  const flags = data.readUInt16BE(2)
  const qdcount = data.readUInt16BE(4)
  const ancount = data.readUInt16BE(6)
  let offset = 12
  const questions: DnsResponse['questions'] = []
  for (let i = 0; i < qdcount; i++) {
    const decoded = decodeDnsName(data, offset)
    offset = decoded.offset
    if (offset + 4 > data.length) throw new Error('dns question truncated')
    questions.push({
      name: decoded.name,
      type: data.readUInt16BE(offset),
      class: data.readUInt16BE(offset + 2)
    })
    offset += 4
  }
  const answers: DnsAnswer[] = []
  for (let i = 0; i < ancount; i++) {
    const decoded = decodeDnsName(data, offset)
    offset = decoded.offset
    if (offset + 10 > data.length) throw new Error('dns answer truncated')
    const type = data.readUInt16BE(offset)
    const cls = data.readUInt16BE(offset + 2)
    const ttl = data.readUInt32BE(offset + 4)
    const rdlength = data.readUInt16BE(offset + 8)
    offset += 10
    if (offset + rdlength > data.length) throw new Error('dns rdata truncated')
    let value: string
    if (type === DNS_TYPE_A && rdlength === 4) {
      value = `${data[offset]}.${data[offset + 1]}.${data[offset + 2]}.${data[offset + 3]}`
    } else if (type === DNS_TYPE_NS || type === DNS_TYPE_CNAME) {
      value = decodeDnsName(data, offset).name
    } else {
      value = data.subarray(offset, offset + rdlength).toString('hex')
    }
    answers.push({ name: decoded.name, type, class: cls, ttl, data: value })
    offset += rdlength
  }
  return { id, flags, questions, answers }
}

export function parseDnsARecords(data: Buffer): string[] {
  const parsed = parseDnsResponse(data)
  return dedupe(
    parsed.answers
      .filter((answer) => answer.type === DNS_TYPE_A && isIP(answer.data) === 4)
      .map((answer) => answer.data)
  )
}

export function parseDohAnswers(payload: unknown, rrType = 'A'): string[] {
  if (!payload || typeof payload !== 'object') return []
  const wanted =
    typeof rrType === 'string'
      ? { A: DNS_TYPE_A, NS: DNS_TYPE_NS, CNAME: DNS_TYPE_CNAME }[rrType.toUpperCase()]
      : rrType
  if (wanted === undefined) return []
  const record = payload as { Answer?: unknown; answers?: unknown }
  const answers = Array.isArray(record.Answer)
    ? record.Answer
    : Array.isArray(record.answers)
      ? record.answers
      : []
  const out: string[] = []
  for (const item of answers) {
    if (!item || typeof item !== 'object') continue
    const entry = item as { type?: unknown; data?: unknown }
    let kind: number | undefined
    if (typeof entry.type === 'number') kind = entry.type
    else if (typeof entry.type === 'string') {
      const raw = entry.type.trim()
      kind = /^\d+$/.test(raw)
        ? Number(raw)
        : { A: DNS_TYPE_A, NS: DNS_TYPE_NS, CNAME: DNS_TYPE_CNAME }[raw.toUpperCase()]
    }
    if (kind !== wanted || typeof entry.data !== 'string') continue
    const value = entry.data.trim()
    if (wanted === DNS_TYPE_A) {
      if (isIP(value) !== 4) continue
      out.push(value)
    } else {
      const name = value.replace(/\.$/, '')
      if (name) out.push(name)
    }
  }
  return dedupe(out)
}

function dedupe<T>(items: T[]): T[] {
  const out: T[] = []
  const seen = new Set<T>()
  for (const item of items) {
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

async function dohQuery(name: string, rrType = 'A', timeoutMs = DOH_TIMEOUT_MS): Promise<string[]> {
  const res = await axios.get(EXIT_IP_DOH_URL, {
    params: { name, type: rrType },
    timeout: timeoutMs,
    proxy: false,
    responseType: 'json',
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'application/dns-json, application/json'
    },
    validateStatus: (status) => status >= 200 && status < 300
  })
  return parseDohAnswers(res.data, rrType)
}

function udpQuery(
  socket: dgram.Socket,
  server: string,
  packet: Buffer,
  qid: number,
  timeoutMs: number
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: Buffer | null): void => {
      if (settled) return
      settled = true
      socket.off('message', onMessage)
      socket.off('error', onError)
      clearTimeout(timer)
      resolve(value)
    }
    const onMessage = (msg: Buffer): void => {
      if (msg.length >= 12 && msg.readUInt16BE(0) === qid) finish(msg)
    }
    const onError = (): void => finish(null)
    const timer = setTimeout(() => finish(null), timeoutMs)
    socket.on('message', onMessage)
    socket.on('error', onError)
    try {
      socket.send(packet, 53, server, (error) => {
        if (error) finish(null)
      })
    } catch {
      finish(null)
    }
  })
}

export interface UdpCollectOptions {
  maxQueries?: number
  totalTimeoutMs?: number
  perQueryTimeoutMs?: number
  shouldStop?: () => boolean
}

export async function udpCollectExitIps(
  servers: string[],
  host: string,
  options: UdpCollectOptions = {}
): Promise<string[]> {
  const nsIps = dedupe(servers.map((ip) => ip.trim()).filter((ip) => isIP(ip) === 4))
  const maxQueries = options.maxQueries ?? DNS_QUERY_COUNT
  const totalTimeoutMs = options.totalTimeoutMs ?? DNS_TOTAL_TIMEOUT_MS
  const perQueryTimeoutMs = options.perQueryTimeoutMs ?? DNS_PER_QUERY_TIMEOUT_MS
  if (nsIps.length === 0 || maxQueries <= 0) return []
  const results: string[] = []
  const seen = new Set<string>()
  const failures = new Map<string, number>(nsIps.map((ip) => [ip, 0]))
  const deadline = Date.now() + Math.max(100, totalTimeoutMs)
  const socket = dgram.createSocket('udp4')
  let stagnant = 0
  try {
    for (let index = 0; index < maxQueries; index++) {
      if (Date.now() >= deadline) break
      if (options.shouldStop?.()) break
      const alive = nsIps.filter((ip) => (failures.get(ip) ?? 0) < 3)
      if (alive.length === 0) break
      const server = alive[index % alive.length]
      const qid = randomInt(0, 0x10000)
      const raw = await udpQuery(
        socket,
        server,
        buildDnsQuery(host, DNS_TYPE_A, qid),
        qid,
        perQueryTimeoutMs
      )
      if (raw) {
        failures.set(server, 0)
        let added = false
        try {
          for (const ip of parseDnsARecords(raw)) {
            if (seen.has(ip)) continue
            seen.add(ip)
            results.push(ip)
            added = true
          }
        } catch {
          failures.set(server, (failures.get(server) ?? 0) + 1)
          continue
        }
        stagnant = added ? 0 : stagnant + 1
      } else {
        failures.set(server, (failures.get(server) ?? 0) + 1)
      }
      if (results.length >= 2 && stagnant >= 30) break
    }
  } finally {
    try {
      socket.close()
    } catch {
      // socket 已经关闭
    }
  }
  return results
}

export interface DiscoverPoolOptions {
  maxQueries?: number
  totalTimeoutMs?: number
  dohAttempts?: number
  shouldStop?: () => boolean
}

/** 发现节点域名轮询到的出口 IP 池（去重，按发现顺序）。 */
export async function discoverExitIpPool(
  host: string,
  options: DiscoverPoolOptions = {}
): Promise<string[]> {
  const targetHost = normalizeHost(host)
  const results: string[] = []
  const seen = new Set<string>()
  const merge = (ips: string[]): void => {
    for (const ip of ips) {
      if (seen.has(ip)) continue
      seen.add(ip)
      results.push(ip)
    }
  }

  const nsIps: string[] = []
  for (const name of EXIT_IP_NS_BOOTSTRAP_NAMES) {
    try {
      for (const ip of await dohQuery(name, 'A')) {
        if (!nsIps.includes(ip)) nsIps.push(ip)
      }
    } catch {
      // 单个 DoH 失败不影响另一个
    }
  }
  if (nsIps.length > 0 && !options.shouldStop?.()) {
    try {
      merge(
        await udpCollectExitIps(nsIps, targetHost, {
          maxQueries: options.maxQueries,
          totalTimeoutMs: options.totalTimeoutMs,
          shouldStop: options.shouldStop
        })
      )
    } catch {
      // UDP 查询失败时走 DoH 补充
    }
  }

  if (results.length < 2 && !options.shouldStop?.()) {
    const attempts = options.dohAttempts ?? DOH_FALLBACK_ATTEMPTS
    for (let i = 0; i < Math.max(0, attempts); i++) {
      if (options.shouldStop?.()) break
      try {
        merge(await dohQuery(targetHost, 'A'))
      } catch {
        // 忽略单次失败
      }
      if (results.length >= 2) break
    }
  }
  return results
}
