// 自动固定 / 定时巡检的纯逻辑（主进程与渲染进程、单测共用）。

import type { ExitIpProbeResult, ExitIpProbeState } from './exitIp'

export interface ExitIpRankedResult {
  ip: string
  delayMs: number
  result: ExitIpProbeResult
}

/** 可用 = 探测分类 ok 且出口校验一致。 */
export function isExitIpResultUsable(result: ExitIpProbeResult | null | undefined): boolean {
  return Boolean(result && result.state === 'ok' && result.ok && result.egressOk)
}

/** 按延迟从低到高排序所有可用（ok + 出口校验一致）的候选。 */
export function rankUsableExitIps(
  results: Record<string, ExitIpProbeResult> | null | undefined,
  options: { excludeIps?: string[] } = {}
): ExitIpRankedResult[] {
  const excluded = new Set(options.excludeIps || [])
  const ranked: ExitIpRankedResult[] = []
  for (const [ip, result] of Object.entries(results || {})) {
    if (excluded.has(ip)) continue
    if (!isExitIpResultUsable(result)) continue
    if (typeof result.delayMs !== 'number' || !Number.isFinite(result.delayMs)) continue
    ranked.push({ ip, delayMs: result.delayMs, result })
  }
  ranked.sort((a, b) => a.delayMs - b.delayMs || a.ip.localeCompare(b.ip))
  return ranked
}

/** 选出最低延迟的可用 IP；没有则返回 null。 */
export function selectBestExitIp(
  results: Record<string, ExitIpProbeResult> | null | undefined,
  options: { excludeIps?: string[] } = {}
): ExitIpRankedResult | null {
  return rankUsableExitIps(results, options)[0] ?? null
}

export type ExitIpPatrolAction = 'keep' | 'confirm' | 'switch' | 'rescan' | 'no-usable'

export interface ExitIpPatrolDecision {
  action: ExitIpPatrolAction
  ip: string
  reason: string
  state?: ExitIpProbeState
  delayMs?: number | null
}

export interface ExitIpPatrolDecisionInput {
  pinnedIp: string
  firstCheck: ExitIpProbeResult
  // 第一次判定不可用后的复测结果；未复测时为 undefined
  confirmCheck?: ExitIpProbeResult | null
  // 探测已缓存候选（排除当前固定 IP）后的结果；undefined 表示尚未探测候选
  cachedResults?: Record<string, ExitIpProbeResult> | null
  // 重新枚举域名出口池并探测后的结果；undefined 表示尚未重新枚举
  refreshedResults?: Record<string, ExitIpProbeResult> | null
}

/**
 * 巡检决策（纯函数）：
 * 1. 固定 IP 仍可用 → keep；
 * 2. 不可用 → confirm（先复测一次避免瞬断误判）；
 * 3. 复测可用 → keep；复测仍不可用：
 *    - 已探测缓存候选且存在可用 → switch（最低延迟）；
 *    - 尚未探测缓存候选，或缓存候选都不可用但尚未重扫 → rescan；
 *    - 重新枚举出口池并探测后仍没有可用 → no-usable（保留原 pin，下轮再试）。
 */
export function decideExitIpPatrol(input: ExitIpPatrolDecisionInput): ExitIpPatrolDecision {
  const { pinnedIp, firstCheck } = input
  if (isExitIpResultUsable(firstCheck)) {
    return {
      action: 'keep',
      ip: pinnedIp,
      reason: 'still usable',
      state: firstCheck.state,
      delayMs: firstCheck.delayMs
    }
  }
  if (!input.confirmCheck) {
    return {
      action: 'confirm',
      ip: pinnedIp,
      reason: `pinned IP is ${firstCheck.state}; confirming once`,
      state: firstCheck.state,
      delayMs: firstCheck.delayMs
    }
  }
  if (isExitIpResultUsable(input.confirmCheck)) {
    return {
      action: 'keep',
      ip: pinnedIp,
      reason: 'recovered on confirmation probe',
      state: input.confirmCheck.state,
      delayMs: input.confirmCheck.delayMs
    }
  }
  const confirmState = input.confirmCheck.state
  if (!input.cachedResults) {
    return {
      action: 'rescan',
      ip: pinnedIp,
      reason: `pinned IP is ${confirmState} on confirmation; checking cached candidates`,
      state: confirmState,
      delayMs: input.confirmCheck.delayMs
    }
  }
  const cachedBest = selectBestExitIp(input.cachedResults, { excludeIps: [pinnedIp] })
  if (cachedBest) {
    return {
      action: 'switch',
      ip: cachedBest.ip,
      reason: `pinned IP ${pinnedIp} is ${confirmState}; switching to cached candidate`,
      state: cachedBest.result.state,
      delayMs: cachedBest.delayMs
    }
  }
  if (!input.refreshedResults) {
    return {
      action: 'rescan',
      ip: pinnedIp,
      reason: `no usable cached candidate; re-discovering exit pool`,
      state: confirmState,
      delayMs: input.confirmCheck.delayMs
    }
  }
  const refreshedBest = selectBestExitIp(input.refreshedResults, { excludeIps: [pinnedIp] })
  if (refreshedBest) {
    return {
      action: 'switch',
      ip: refreshedBest.ip,
      reason: `pinned IP ${pinnedIp} is ${confirmState}; switching to re-discovered candidate`,
      state: refreshedBest.result.state,
      delayMs: refreshedBest.delayMs
    }
  }
  return {
    action: 'no-usable',
    ip: pinnedIp,
    reason: `no usable exit IP found (pinned IP ${pinnedIp} is ${confirmState})`,
    state: confirmState,
    delayMs: input.confirmCheck.delayMs
  }
}

/** 兼容旧导出名：判断一个探测结果是否可用于自动固定/巡检。 */
export function isExitIpProbeResultOk(result: ExitIpProbeResult | null | undefined): boolean {
  return isExitIpResultUsable(result)
}
