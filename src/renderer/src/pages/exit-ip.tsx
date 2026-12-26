import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, CardBody, Chip, Input, Select, SelectItem } from '@heroui/react'
import { useTranslation } from 'react-i18next'
import BasePage from '@renderer/components/base/base-page'
import { toast } from '@renderer/components/base/toast'
import {
  exitIpCancelScan,
  exitIpPin,
  exitIpScan,
  exitIpSnapshot,
  exitIpUnpin
} from '@renderer/utils/ipc'
import {
  EXIT_IP_DEFAULT_TIMEOUT_S,
  EXIT_IP_DEFAULT_WORKERS,
  EXIT_IP_EHENTAI_TARGET,
  type ExitIpPinView,
  type ExitIpProbeResult,
  type ExitIpProbeState,
  type ExitIpScanRequest,
  type ExitIpSnapshot
} from '../../../shared/exitIp'

const RESULT_TEXT_CLASS: Record<ExitIpProbeState, string> = {
  ok: 'text-success',
  banned: 'text-warning',
  blocked: 'text-warning',
  timeout: 'text-danger',
  failed: 'text-danger',
  pending: 'text-default-500'
}

const RESULT_CHIP_COLOR: Record<
  ExitIpProbeState,
  'success' | 'warning' | 'danger' | 'default' | 'primary' | 'secondary'
> = {
  ok: 'success',
  banned: 'warning',
  blocked: 'warning',
  timeout: 'danger',
  failed: 'danger',
  pending: 'default'
}

function splitKeywords(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

const ExitIp: React.FC = () => {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<ExitIpSnapshot | null>(null)
  const [selectedNode, setSelectedNode] = useState('')
  const [targetMode, setTargetMode] = useState<'preset' | 'custom'>('preset')
  const [customUrl, setCustomUrl] = useState('')
  const [customBanned, setCustomBanned] = useState(EXIT_IP_EHENTAI_TARGET.bannedKeywords.join(', '))
  const [customOk, setCustomOk] = useState('')
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(EXIT_IP_DEFAULT_TIMEOUT_S))
  const [workers, setWorkers] = useState(String(EXIT_IP_DEFAULT_WORKERS))
  const [starting, setStarting] = useState(false)
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setSnapshot(await exitIpSnapshot())
    } catch (error) {
      toast.error(String(error))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!snapshot) return
    if (selectedNode && snapshot.nodes.some((node) => node.name === selectedNode)) return
    const fallback =
      snapshot.defaultNode ||
      snapshot.nodes.find((node) => node.host)?.name ||
      snapshot.nodes[0]?.name ||
      ''
    if (fallback) setSelectedNode(fallback)
  }, [snapshot, selectedNode])

  const running = snapshot?.job.state === 'running'

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      void refresh()
    }, 800)
    return () => window.clearInterval(timer)
  }, [running, refresh])

  const job = snapshot?.job
  const selected = useMemo(
    () => snapshot?.nodes.find((node) => node.name === selectedNode),
    [snapshot, selectedNode]
  )
  const selectedHost = selected?.host || ''
  const scanDisabled = !selectedNode || !selectedHost || running || starting
  const hostPins: ExitIpPinView[] = useMemo(
    () => (snapshot?.pins || []).filter((pin) => job && pin.host === job.host),
    [snapshot, job]
  )
  const pinnedIp = hostPins[0]?.ip || ''

  const counts = useMemo(() => {
    const result = { ok: 0, banned: 0, blocked: 0, timeout: 0, failed: 0 }
    for (const item of Object.values(job?.results || {})) {
      if (item.state in result) result[item.state as keyof typeof result] += 1
    }
    return result
  }, [job?.results])

  const nodeItems = useMemo(() => {
    const nodes = [...(snapshot?.nodes || [])]
    nodes.sort((a, b) => {
      if (Boolean(a.host) !== Boolean(b.host)) return a.host ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return nodes
  }, [snapshot?.nodes])

  const handleScan = async (): Promise<void> => {
    if (!selectedNode || starting) return
    setStarting(true)
    try {
      const request: ExitIpScanRequest = {
        node: selectedNode,
        timeoutSeconds: Number(timeoutSeconds) || EXIT_IP_DEFAULT_TIMEOUT_S,
        workers: Number(workers) || EXIT_IP_DEFAULT_WORKERS
      }
      if (targetMode === 'custom') {
        request.target = {
          url: customUrl,
          bannedKeywords: splitKeywords(customBanned),
          okKeywords: splitKeywords(customOk)
        }
      }
      setSnapshot(await exitIpScan(request))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setStarting(false)
    }
  }

  const handleCancelScan = async (): Promise<void> => {
    try {
      setSnapshot(await exitIpCancelScan())
    } catch (error) {
      toast.error(String(error))
    }
  }

  const handlePin = async (ip: string): Promise<void> => {
    if (!job?.host || busy) return
    setBusy(`pin:${ip}`)
    try {
      setSnapshot(await exitIpPin({ host: job.host, ip }))
      toast.success(`${job.host} → ${ip}`)
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const handleUnpin = async (host: string): Promise<void> => {
    if (busy) return
    setBusy(`unpin:${host}`)
    try {
      setSnapshot(await exitIpUnpin({ host }))
      toast.success(t('exitIp.toast.unpinned'))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const handleUnpinAll = async (): Promise<void> => {
    if (busy) return
    setBusy('unpin:all')
    try {
      setSnapshot(await exitIpUnpin({ all: true }))
      toast.success(t('exitIp.toast.unpinned'))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const resultText = (item: ExitIpProbeResult): string => {
    if (item.state === 'pending') return t('exitIp.state.pending')
    if (item.state === 'ok') return `${t('exitIp.state.ok')} · ${item.delayMs ?? 0} ms`
    return t(`exitIp.state.${item.state}`)
  }

  const resultTitle = (item: ExitIpProbeResult): string => {
    const parts: string[] = []
    if (item.status !== null) parts.push(`HTTP ${item.status}`)
    if (item.error) parts.push(item.error)
    if (item.detail) parts.push(item.detail)
    return parts.join(' · ')
  }

  const pinSummary =
    job?.state === 'running'
      ? job.total > 0
        ? t('exitIp.scanning', { done: job.done, total: job.total })
        : t('exitIp.discovering')
      : job?.state === 'error'
        ? `${t('exitIp.error')}: ${job.error}`
        : job?.state === 'done'
          ? job.cancelled
            ? t('exitIp.cancelled')
            : t('exitIp.doneSummary', counts)
          : ''

  return (
    <BasePage title={t('exitIp.title')}>
      <Card className="m-2">
        <CardBody className="gap-3">
          <div className="text-sm text-default-500">{t('exitIp.note')}</div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Select
              size="sm"
              aria-label={t('exitIp.node')}
              label={t('exitIp.node')}
              disallowEmptySelection
              isDisabled={running}
              selectedKeys={selectedNode ? [selectedNode] : []}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0]
                if (typeof first === 'string' && first) setSelectedNode(first)
              }}
            >
              {nodeItems.map((node) => (
                <SelectItem key={node.name} textValue={node.name}>
                  {node.host ? node.name : `${node.name} · IP`}
                </SelectItem>
              ))}
            </Select>
            <div className="flex flex-col justify-center gap-1 text-sm">
              <div>
                {t('exitIp.host')}: <span className="font-mono">{selectedHost || '—'}</span>
              </div>
              {selected && !selectedHost && (
                <div className="text-warning">{t('exitIp.noHost')}</div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <Select
              size="sm"
              aria-label={t('exitIp.target')}
              label={t('exitIp.target')}
              disallowEmptySelection
              isDisabled={running}
              selectedKeys={[targetMode]}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0]
                if (first === 'preset' || first === 'custom') setTargetMode(first)
              }}
            >
              <SelectItem key="preset">{t('exitIp.target.ehentai')}</SelectItem>
              <SelectItem key="custom">{t('exitIp.target.custom')}</SelectItem>
            </Select>
            <Input
              size="sm"
              type="number"
              label={t('exitIp.timeout')}
              isDisabled={running}
              value={timeoutSeconds}
              onValueChange={setTimeoutSeconds}
            />
            <Input
              size="sm"
              type="number"
              label={t('exitIp.workers')}
              isDisabled={running}
              value={workers}
              onValueChange={setWorkers}
            />
            <div className="flex items-center gap-2">
              <Button
                color="primary"
                size="sm"
                isLoading={starting}
                isDisabled={scanDisabled}
                onPress={() => {
                  void handleScan()
                }}
              >
                {t('exitIp.scan')}
              </Button>
              {running && (
                <Button
                  size="sm"
                  variant="flat"
                  onPress={() => {
                    void handleCancelScan()
                  }}
                >
                  {t('exitIp.cancel')}
                </Button>
              )}
            </div>
          </div>

          {targetMode === 'custom' && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <Input
                size="sm"
                label={t('exitIp.target.url')}
                placeholder="https://example.com/"
                isDisabled={running}
                value={customUrl}
                onValueChange={setCustomUrl}
              />
              <Input
                size="sm"
                label={t('exitIp.target.banned')}
                placeholder={t('exitIp.target.bannedPlaceholder')}
                isDisabled={running}
                value={customBanned}
                onValueChange={setCustomBanned}
              />
              <Input
                size="sm"
                label={t('exitIp.target.ok')}
                placeholder={t('exitIp.target.okPlaceholder')}
                isDisabled={running}
                value={customOk}
                onValueChange={setCustomOk}
              />
            </div>
          )}

          {job && job.state !== 'idle' && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-mono">{job.node}</span>
              <span className="text-default-500">·</span>
              <span className="font-mono">{job.host}</span>
              <span className="text-default-500">·</span>
              <span className={job.state === 'error' ? 'text-danger' : ''}>{pinSummary}</span>
            </div>
          )}
        </CardBody>
      </Card>

      <Card className="m-2">
        <CardBody className="gap-2">
          <div className="flex items-center justify-between">
            <div className="text-md font-bold">{t('exitIp.pins.title')}</div>
            {(snapshot?.pins.length || 0) > 0 && (
              <Button
                size="sm"
                variant="flat"
                color="danger"
                isLoading={busy === 'unpin:all'}
                isDisabled={running || Boolean(busy)}
                onPress={() => {
                  void handleUnpinAll()
                }}
              >
                {t('exitIp.clearPins')}
              </Button>
            )}
          </div>
          {!snapshot || snapshot.pins.length === 0 ? (
            <div className="text-sm text-default-500">{t('exitIp.pins.none')}</div>
          ) : (
            <div className="flex flex-col gap-2">
              {snapshot.pins.map((pin) => (
                <div
                  key={pin.host}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-medium bg-default-100 px-3 py-2 text-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{pin.host}</span>
                    <span>→</span>
                    <span className="font-mono">{pin.ip}</span>
                    {pin.active === true && (
                      <Chip size="sm" color="success" variant="flat">
                        {t('exitIp.pins.active')}
                      </Chip>
                    )}
                    {pin.active === false && (
                      <Chip size="sm" color="warning" variant="flat">
                        {t('exitIp.pins.inactive')}
                      </Chip>
                    )}
                    {pin.active === null && (
                      <Chip size="sm" color="default" variant="flat">
                        {t('exitIp.pins.unverified')}
                      </Chip>
                    )}
                    {pin.usedBy.length > 0 && (
                      <span className="text-default-500">
                        {t('exitIp.pins.usedBy', { groups: pin.usedBy.join(', ') })}
                      </span>
                    )}
                    {pin.active !== null && (
                      <span className="text-default-500">
                        {t('exitIp.pins.egress', { ip: pin.egressIp || '—' })}
                      </span>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="flat"
                    color="danger"
                    isLoading={busy === `unpin:${pin.host}`}
                    isDisabled={running || Boolean(busy)}
                    onPress={() => {
                      void handleUnpin(pin.host)
                    }}
                  >
                    {t('exitIp.cancelPin')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      {job && job.pool.length > 0 && (
        <Card className="m-2">
          <CardBody>
            <div className="overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-default-500">
                    <th className="py-2 pr-3">{t('exitIp.table.ip')}</th>
                    <th className="py-2 pr-3">{t('exitIp.table.egress')}</th>
                    <th className="py-2 pr-3">{t('exitIp.table.latency')}</th>
                    <th className="py-2 pr-3">{t('exitIp.table.result')}</th>
                    <th className="py-2">{t('exitIp.table.action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {job.pool.map((ip) => {
                    const item = job.results[ip]
                    const isPinned = pinnedIp === ip
                    return (
                      <tr key={ip} className="border-t border-default-200/60">
                        <td className="py-2 pr-3 font-mono">{ip}</td>
                        <td className="py-2 pr-3">
                          {item && item.state !== 'pending' ? (
                            item.egressOk ? (
                              <span className="text-success">{t('exitIp.table.egressOk')}</span>
                            ) : (
                              <span className="text-danger">
                                {item.egressIp
                                  ? t('exitIp.table.egressMismatch', { ip: item.egressIp })
                                  : t('exitIp.table.egressFailed')}
                              </span>
                            )
                          ) : (
                            <span className="text-default-500">—</span>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {item && item.state !== 'pending' && item.delayMs !== null
                            ? `${item.delayMs} ms`
                            : '—'}
                        </td>
                        <td className="py-2 pr-3">
                          {item ? (
                            <span
                              className={RESULT_TEXT_CLASS[item.state]}
                              title={resultTitle(item)}
                            >
                              {item.state === 'pending' && job.state === 'running'
                                ? t('exitIp.state.running')
                                : resultText(item)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2">
                          {isPinned ? (
                            <Chip size="sm" color="success" variant="flat">
                              {t('exitIp.table.pinned')}
                            </Chip>
                          ) : (
                            <Button
                              size="sm"
                              variant="flat"
                              color="primary"
                              isDisabled={running || Boolean(busy) || job.state === 'error'}
                              isLoading={busy === `pin:${ip}`}
                              onPress={() => {
                                void handlePin(ip)
                              }}
                            >
                              {t('exitIp.table.pin')}
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {job.state !== 'running' && job.pool.some((ip) => job.results[ip]?.ok) && (
              <div className="mt-2 flex flex-wrap gap-2 text-sm text-default-500">
                {job.pool.map((ip) => {
                  const item = job.results[ip]
                  if (!item) return null
                  return (
                    <Chip key={ip} size="sm" color={RESULT_CHIP_COLOR[item.state]} variant="flat">
                      {ip} · {resultText(item)}
                    </Chip>
                  )
                })}
              </div>
            )}
          </CardBody>
        </Card>
      )}
    </BasePage>
  )
}

export default ExitIp
