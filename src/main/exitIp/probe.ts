// 出口 IP 探测：经临时核心的本地 mixed 端口请求目标站点并分类，再用 api.ipify.org 校验实际出口 IP。
// 分类规则与原型 Ehentai-Node-Checker/ehentai_probe.py 一致（纯函数，便于单测）。
import { isIP } from 'net'
import { ProxyAgent, request } from 'undici'
import type { ExitIpProbeResult, ExitIpProbeTarget } from '../../shared/exitIp'

export const EXIT_IP_CHECK_URL = 'https://api.ipify.org?format=json'
export const EXIT_IP_MAX_BODY_BYTES = 32 * 1024
export const EXIT_IP_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface ExitIpClassifyResult {
  state: 'ok' | 'banned' | 'blocked' | 'failed'
  ok: boolean
  status: number | null
  error: string
  detail: string
}

type HeaderMap = Record<string, unknown> | { get?: (name: string) => unknown } | undefined

function snippet(text: string, limit = 120): string {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit)
}

function headerValue(headers: HeaderMap, name: string): string {
  if (!headers) return ''
  const lower = name.toLowerCase()
  const asGetter = headers as { get?: unknown }
  if (typeof asGetter.get === 'function') {
    try {
      const value = (asGetter.get as (key: string) => unknown)(lower)
      if (value !== undefined && value !== null) return String(value)
    } catch {
      // 继续按普通对象读取
    }
  }
  const record = headers as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      const value = record[key]
      if (value === undefined || value === null) continue
      return Array.isArray(value) ? value.join(', ') : String(value)
    }
  }
  return ''
}

/** 把一次 HTTP 响应映射为 ok / banned / blocked / failed。 */
export function classifyExitIpResponse(
  target: ExitIpProbeTarget,
  statusCode: number | null | undefined,
  headers: HeaderMap,
  body: string
): ExitIpClassifyResult {
  let code = 0
  try {
    code = Number(statusCode || 0)
  } catch {
    code = 0
  }
  const text = String(body || '')
  const lower = text.toLowerCase()
  const status = code || null
  const base: ExitIpClassifyResult = { state: 'failed', ok: false, status, error: '', detail: '' }

  // 1) IP 限流页：通常也是 HTTP 200，必须在 ok 之前判断
  const bannedMarker = target.bannedKeywords.find((marker) => marker && lower.includes(marker))
  if (bannedMarker) {
    const expires = text.match(/the ban expires in[^.<]*/i)
    return {
      ...base,
      state: 'banned',
      error: 'IP rate-limited',
      detail: snippet(expires ? expires[0] : text)
    }
  }

  // 2) 拦截：403 / 429、cf-mitigated: challenge、503 + cloudflare、挑战页关键词
  const server = headerValue(headers, 'server').toLowerCase()
  const mitigated = headerValue(headers, 'cf-mitigated').trim().toLowerCase()
  const challengeBody = target.blockedKeywords.some((marker) => marker && lower.includes(marker))
  const blocked =
    code === 403 ||
    code === 429 ||
    mitigated === 'challenge' ||
    (code === 503 && server.includes('cloudflare')) ||
    challengeBody
  if (blocked) {
    const cfLike =
      server.includes('cloudflare') ||
      mitigated === 'challenge' ||
      challengeBody ||
      Boolean(headerValue(headers, 'cf-ray'))
    return {
      ...base,
      state: 'blocked',
      error: cfLike ? 'Cloudflare challenge' : `HTTP ${code}`,
      detail: snippet(text)
    }
  }

  // 3) 正常页面
  if (
    code >= 200 &&
    code < 400 &&
    target.okKeywords.some((marker) => marker && lower.includes(marker))
  ) {
    return { ...base, state: 'ok', ok: true }
  }

  // 4) 其它
  return { ...base, state: 'failed', error: code ? `HTTP ${code}` : 'Unexpected response' }
}

interface ErrorInfo {
  name: string
  code: string
  message: string
}

function describeError(error: unknown, depth = 0): ErrorInfo {
  if (!error || typeof error !== 'object' || depth > 4) {
    return { name: 'Error', code: '', message: String(error ?? '') }
  }
  const record = error as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown }
  const info: ErrorInfo = {
    name: typeof record.name === 'string' ? record.name : 'Error',
    code: typeof record.code === 'string' ? record.code : '',
    message: typeof record.message === 'string' ? record.message : String(error)
  }
  if (!info.code && record.cause) {
    const cause = describeError(record.cause, depth + 1)
    info.code = cause.code
    if (!info.message) info.message = cause.message
  }
  return info
}

export function classifyExitIpError(error: unknown): {
  state: 'timeout' | 'failed'
  error: string
} {
  const info = describeError(error)
  const signature = `${info.name} ${info.code} ${info.message}`
  if (/timeout|timed out|UND_ERR_.*TIMEOUT|ETIMEDOUT/i.test(signature)) {
    return { state: 'timeout', error: 'Timeout' }
  }
  const label = info.code ? `${info.name} (${info.code})` : info.name
  return { state: 'failed', error: `${label}: ${info.message}`.slice(0, 160) }
}

function createProxyAgent(port: number, timeoutMs: number): ProxyAgent {
  return new ProxyAgent({
    uri: `http://127.0.0.1:${port}`,
    connect: { timeout: timeoutMs },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs
  })
}

async function closeAgent(agent: ProxyAgent): Promise<void> {
  try {
    await agent.close()
  } catch {
    // 已经关闭
  }
}

async function readBodyLimited(
  body: AsyncIterable<Uint8Array> & { destroy?: () => void },
  limit: number
): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (total + buf.length > limit) {
        chunks.push(buf.subarray(0, limit - total))
        total = limit
        break
      }
      chunks.push(buf)
      total += buf.length
    }
  } catch {
    // 读取中断时使用已读到的内容
  }
  try {
    body.destroy?.()
  } catch {
    // ignore
  }
  return Buffer.concat(chunks).toString('utf8')
}

export interface ExitIpUrlResult {
  state: 'ok' | 'banned' | 'blocked' | 'timeout' | 'failed'
  ok: boolean
  status: number | null
  delayMs: number
  error: string
  detail: string
}

/** 经本地 mixed 端口发一次 GET 并按 target 分类；不抛异常。 */
export async function probeExitIpUrl(
  port: number,
  target: ExitIpProbeTarget,
  timeoutMs: number
): Promise<ExitIpUrlResult> {
  const agent = createProxyAgent(port, timeoutMs)
  const started = Date.now()
  try {
    const res = await request(target.url, {
      dispatcher: agent,
      method: 'GET',
      headers: {
        'user-agent': EXIT_IP_BROWSER_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        connection: 'close'
      },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      maxRedirections: 3
    })
    const body = await readBodyLimited(
      res.body as AsyncIterable<Uint8Array> & { destroy?: () => void },
      EXIT_IP_MAX_BODY_BYTES
    )
    const delayMs = Date.now() - started
    const classified = classifyExitIpResponse(target, res.statusCode, res.headers, body)
    return { ...classified, delayMs }
  } catch (error) {
    const delayMs = Date.now() - started
    const classified = classifyExitIpError(error)
    return { ...classified, ok: false, status: null, delayMs, detail: '' }
  } finally {
    await closeAgent(agent)
  }
}

/** 经本地 mixed 端口请求 api.ipify.org，返回实际出口 IP 字符串或空串。 */
export async function fetchExitIpViaProxy(port: number, timeoutMs: number): Promise<string> {
  const agent = createProxyAgent(port, timeoutMs)
  try {
    const res = await request(EXIT_IP_CHECK_URL, {
      dispatcher: agent,
      method: 'GET',
      headers: {
        'user-agent': EXIT_IP_BROWSER_UA,
        accept: 'application/json',
        connection: 'close'
      },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs
    })
    if (res.statusCode !== 200) return ''
    const text = await readBodyLimited(
      res.body as AsyncIterable<Uint8Array> & { destroy?: () => void },
      4096
    )
    let value = text.trim()
    try {
      const data = JSON.parse(value) as { ip?: unknown }
      if (data && typeof data.ip === 'string') value = data.ip.trim()
    } catch {
      // 纯文本 IP
    }
    return isIP(value) ? value : ''
  } catch {
    return ''
  } finally {
    await closeAgent(agent)
  }
}

export async function probeExitIpCandidate(
  port: number,
  expectedIp: string,
  target: ExitIpProbeTarget,
  timeoutMs: number
): Promise<ExitIpProbeResult> {
  const res = await probeExitIpUrl(port, target, timeoutMs)
  const egressIp = await fetchExitIpViaProxy(port, timeoutMs)
  return {
    state: res.state,
    ok: res.ok,
    status: res.status,
    delayMs: res.delayMs,
    error: res.error,
    detail: res.detail,
    egressIp,
    egressOk: Boolean(egressIp) && egressIp === expectedIp
  }
}

export function pendingExitIpResult(): ExitIpProbeResult {
  return {
    state: 'pending',
    ok: false,
    status: null,
    delayMs: null,
    error: '',
    detail: '',
    egressIp: '',
    egressOk: false
  }
}
