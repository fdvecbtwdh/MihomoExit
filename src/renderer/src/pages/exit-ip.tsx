import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, CardBody, Chip, Input, Select, SelectItem, Switch } from '@heroui/react'
import { useTranslation } from 'react-i18next'
import BasePage from '@renderer/components/base/base-page'
import { toast } from '@renderer/components/base/toast'
import {
  exitIpCancelAutoScan,
  exitIpCancelScan,
  exitIpDeletePreset,
  exitIpInspectTarget,
  exitIpPatrolNow,
  exitIpPin,
  exitIpSavePreset,
  exitIpScan,
  exitIpScanAll,
  exitIpSetAuto,
  exitIpSnapshot,
  exitIpUnpin
} from '@renderer/utils/ipc'
import {
  EXIT_IP_DEFAULT_INTERVAL_MINUTES,
  EXIT_IP_DEFAULT_TIMEOUT_S,
  EXIT_IP_DEFAULT_WORKERS,
  EXIT_IP_GENERIC_TARGET,
  EXIT_IP_HANIME1_TARGET,
  type ExitIpAutoDomainResult,
  type ExitIpPinView,
  type ExitIpPresetInput,
  type ExitIpProbeResult,
  type ExitIpProbeState,
  type ExitIpScanRequest,
  type ExitIpSnapshot,
  type ExitIpTargetInspectResult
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

const DOMAIN_STATE_COLOR: Record<
  ExitIpAutoDomainResult['state'],
  'success' | 'warning' | 'danger' | 'default' | 'primary' | 'secondary'
> = {
  pending: 'default',
  scanning: 'primary',
  probing: 'primary',
  done: 'success',
  skipped: 'warning',
  error: 'danger'
}

function splitKeywords(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseStatusList(text: string): number[] {
  const out: number[] = []
  for (const part of text.split(/[,，\s]+/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const n = Number(trimmed)
    if (!Number.isInteger(n) || n < 100 || n > 599) continue
    if (!out.includes(n)) out.push(n)
  }
  return out
}

function formatTime(ms: number): string {
  if (!ms) return '—'
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return String(ms)
  }
}

const ExitIp: React.FC = () => {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<ExitIpSnapshot | null>(null)
  const [selectedNode, setSelectedNode] = useState('')
  const [targetSource, setTargetSource] = useState('e-hentai')
  const [editingPresetId, setEditingPresetId] = useState('')
  const [targetName, setTargetName] = useState('')
  const [targetUrl, setTargetUrl] = useState('')
  const [targetOk, setTargetOk] = useState('')
  const [targetBanned, setTargetBanned] = useState('')
  const [targetBlocked, setTargetBlocked] = useState('')
  const [targetOkStatuses, setTargetOkStatuses] = useState('')
  const [targetFollow, setTargetFollow] = useState(true)
  const [targetCf, setTargetCf] = useState(true)
  const [inspectUrl, setInspectUrl] = useState('')
  const [inspecting, setInspecting] = useState(false)
  const [inspectResult, setInspectResult] = useState<ExitIpTargetInspectResult | null>(null)
  const [savingPreset, setSavingPreset] = useState(false)
  const [intervalInput, setIntervalInput] = useState(String(EXIT_IP_DEFAULT_INTERVAL_MINUTES))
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

  const autoIntervalMinutes = snapshot?.auto.intervalMinutes
  useEffect(() => {
    if (autoIntervalMinutes === undefined) return
    setIntervalInput(String(autoIntervalMinutes))
  }, [autoIntervalMinutes])

  const running = snapshot?.job.state === 'running'
  const autoRunning = snapshot?.autoJob.state === 'running'
  const patrolRunning = snapshot?.patrol.running === true
  const anyRunning = running || autoRunning || patrolRunning

  useEffect(() => {
    if (!anyRunning && !snapshot?.auto.enabled) return
    const timer = window.setInterval(
      () => {
        void refresh()
      },
      anyRunning ? 800 : 5000
    )
    return () => window.clearInterval(timer)
  }, [anyRunning, snapshot?.auto.enabled, refresh])

  const job = snapshot?.job
  const autoJob = snapshot?.autoJob
  const selected = useMemo(
    () => snapshot?.nodes.find((node) => node.name === selectedNode),
    [snapshot, selectedNode]
  )
  const selectedHost = selected?.host || ''
  const scanDisabled = !selectedNode || !selectedHost || anyRunning || starting
  const hostPins: ExitIpPinView[] = useMemo(
    () => (snapshot?.pins || []).filter((pin) => job && pin.host === job.host),
    [snapshot, job]
  )
  const pinnedIp = hostPins[0]?.ip || ''
  const showTargetForm =
    targetSource === 'generic' || targetSource === 'custom' || targetSource.startsWith('preset:')
  const hasAutoPins = (snapshot?.pins || []).some((pin) => pin.source === 'auto')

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

  const applyPresetForm = (preset: ExitIpPresetInput): void => {
    setTargetName(preset.name || '')
    setTargetUrl(preset.url || '')
    setTargetOk((preset.okKeywords || []).join(', '))
    setTargetBanned((preset.bannedKeywords || []).join(', '))
    setTargetBlocked((preset.blockedKeywords || []).join(', '))
    setTargetOkStatuses((preset.okStatuses || []).join(', '))
    setTargetFollow(preset.followRedirects !== false)
    setTargetCf(preset.cfChallengeDetection !== false)
  }

  const handleTargetSourceChange = (source: string): void => {
    setTargetSource(source)
    setInspectResult(null)
    if (source === 'e-hentai' || source === 'hanime1') {
      setEditingPresetId('')
      return
    }
    if (source === 'generic') {
      setEditingPresetId('')
      applyPresetForm({
        name: EXIT_IP_GENERIC_TARGET.name,
        url: EXIT_IP_GENERIC_TARGET.url,
        okKeywords: [],
        bannedKeywords: [],
        blockedKeywords: [],
        okStatuses: [],
        followRedirects: true,
        cfChallengeDetection: true
      })
      return
    }
    if (source === 'custom') {
      setEditingPresetId('')
      applyPresetForm({
        name: '',
        url: '',
        okKeywords: [],
        bannedKeywords: [],
        blockedKeywords: [],
        okStatuses: [],
        followRedirects: true,
        cfChallengeDetection: true
      })
      return
    }
    if (source.startsWith('preset:')) {
      const id = source.slice('preset:'.length)
      const preset = snapshot?.presets.find((item) => item.id === id)
      if (!preset) return
      setEditingPresetId(id)
      applyPresetForm(preset)
    }
  }

  const buildTargetInput = (): ExitIpPresetInput | { id: string } => {
    if (targetSource === 'e-hentai') return { id: 'e-hentai' }
    if (targetSource === 'hanime1') return { id: 'hanime1' }
    const common = {
      name: targetSource === 'generic' ? EXIT_IP_GENERIC_TARGET.name : targetName.trim(),
      url: targetUrl.trim(),
      okKeywords: splitKeywords(targetOk),
      bannedKeywords: splitKeywords(targetBanned),
      blockedKeywords: splitKeywords(targetBlocked),
      okStatuses: parseStatusList(targetOkStatuses),
      followRedirects: targetFollow,
      cfChallengeDetection: targetCf
    }
    if (targetSource === 'generic') return { id: 'generic', ...common }
    if (targetSource.startsWith('preset:')) {
      return { id: 'custom', ...common }
    }
    return { id: 'custom', ...common }
  }

  const handleSavePreset = async (): Promise<void> => {
    if (savingPreset) return
    if (!targetName.trim() || !targetUrl.trim()) {
      toast.error(t('exitIp.presets.needNameUrl'))
      return
    }
    setSavingPreset(true)
    try {
      const request: ExitIpPresetInput = {
        id: targetSource.startsWith('preset:') ? editingPresetId : undefined,
        name: targetName.trim(),
        url: targetUrl.trim(),
        okKeywords: splitKeywords(targetOk),
        bannedKeywords: splitKeywords(targetBanned),
        blockedKeywords: splitKeywords(targetBlocked),
        okStatuses: parseStatusList(targetOkStatuses),
        followRedirects: targetFollow,
        cfChallengeDetection: targetCf
      }
      const next = await exitIpSavePreset(request)
      setSnapshot(next)
      const saved =
        (request.id && next.presets.find((item) => item.id === request.id)) ||
        [...next.presets].reverse().find((item) => item.name === request.name)
      if (saved) {
        setTargetSource(`preset:${saved.id}`)
        setEditingPresetId(saved.id)
      }
      toast.success(t('exitIp.presets.saved'))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setSavingPreset(false)
    }
  }

  const handleDeletePreset = async (): Promise<void> => {
    if (!editingPresetId || busy) return
    setBusy('preset:delete')
    try {
      const next = await exitIpDeletePreset({ id: editingPresetId })
      setSnapshot(next)
      setEditingPresetId('')
      setTargetSource('e-hentai')
      toast.success(t('exitIp.presets.deleted'))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const handleInspect = async (): Promise<void> => {
    const url = inspectUrl.trim()
    if (!url || inspecting) return
    setInspecting(true)
    try {
      const result = await exitIpInspectTarget({
        url,
        timeoutSeconds: Number(timeoutSeconds) || EXIT_IP_DEFAULT_TIMEOUT_S
      })
      setInspectResult(result)
      if (result.suggested) {
        setTargetSource('custom')
        setEditingPresetId('')
        applyPresetForm(result.suggested)
        if (result.blocked) {
          toast.warning(
            `${t('exitIp.inspect.blocked')}: ${result.blockedReason || `HTTP ${result.status}`}`
          )
        } else if (result.error) {
          toast.error(`${t('exitIp.inspect.failed')}: ${result.error}`)
        } else {
          toast.success(t('exitIp.inspect.generated'))
        }
      }
    } catch (error) {
      toast.error(`${t('exitIp.inspect.failed')}: ${String(error)}`)
    } finally {
      setInspecting(false)
    }
  }

  const handleScan = async (): Promise<void> => {
    if (!selectedNode || starting) return
    setStarting(true)
    try {
      const request: ExitIpScanRequest = {
        node: selectedNode,
        timeoutSeconds: Number(timeoutSeconds) || EXIT_IP_DEFAULT_TIMEOUT_S,
        workers: Number(workers) || EXIT_IP_DEFAULT_WORKERS
      }
      if (targetSource !== 'e-hentai' && targetSource !== 'hanime1') {
        request.target = buildTargetInput() as ExitIpPresetInput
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

  const handleScanAll = async (): Promise<void> => {
    if (autoRunning || starting) return
    setStarting(true)
    try {
      setSnapshot(
        await exitIpScanAll({
          target: buildTargetInput() as ExitIpPresetInput,
          timeoutSeconds: Number(timeoutSeconds) || EXIT_IP_DEFAULT_TIMEOUT_S,
          workers: Number(workers) || EXIT_IP_DEFAULT_WORKERS
        })
      )
    } catch (error) {
      toast.error(String(error))
    } finally {
      setStarting(false)
    }
  }

  const handleCancelAutoScan = async (): Promise<void> => {
    try {
      setSnapshot(await exitIpCancelAutoScan())
    } catch (error) {
      toast.error(String(error))
    }
  }

  const handleSetAuto = async (request: {
    enabled?: boolean
    intervalMinutes?: number
  }): Promise<void> => {
    if (busy) return
    setBusy('auto')
    try {
      setSnapshot(await exitIpSetAuto(request))
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const handlePatrolNow = async (): Promise<void> => {
    if (busy || anyRunning) return
    setBusy('patrol')
    try {
      setSnapshot(await exitIpPatrolNow())
    } catch (error) {
      toast.error(String(error))
    } finally {
      setBusy('')
    }
  }

  const handlePin = async (ip: string): Promise<void> => {
    if (!job?.host || busy) return
    setBusy(`pin:${ip}`)
    try {
      const result = job.results[ip]
      setSnapshot(
        await exitIpPin({
          host: job.host,
          ip,
          target:
            targetSource === 'e-hentai' || targetSource === 'hanime1'
              ? undefined
              : (buildTargetInput() as ExitIpPresetInput),
          delayMs: typeof result?.delayMs === 'number' ? result.delayMs : undefined
        })
      )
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
    if (item.state !== 'pending' && !item.egressOk) {
      parts.push(item.egressIp ? `egress ${item.egressIp}` : 'egress failed')
    }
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

  const autoSummary =
    autoJob?.state === 'running'
      ? t('exitIp.auto.progress', { done: autoJob.done, total: autoJob.total })
      : autoJob?.state === 'error'
        ? `${t('exitIp.auto.error')}: ${autoJob.error}`
        : autoJob?.state === 'done'
          ? autoJob.cancelled
            ? t('exitIp.auto.cancelled')
            : t('exitIp.auto.done', {
                done: autoJob.done,
                total: autoJob.total,
                pinned: autoJob.pinnedCount
              })
          : ''

  return (
    <BasePage title={t('exitIp.title')}>
      <Card className="m-2">
        <CardBody className="gap-3">
          <div className="text-sm text-default-500">{t('exitIp.note')}</div>

          <div className="text-sm font-bold">{t('exitIp.targetSection')}</div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Select
              size="sm"
              aria-label={t('exitIp.target')}
              label={t('exitIp.target')}
              disallowEmptySelection
              isDisabled={anyRunning}
              selectedKeys={[targetSource]}
              onSelectionChange={(keys) => {
                const first = Array.from(keys)[0]
                if (typeof first === 'string' && first) handleTargetSourceChange(first)
              }}
            >
              {[
                <SelectItem key="e-hentai">{t('exitIp.target.ehentai')}</SelectItem>,
                <SelectItem key="hanime1">{t('exitIp.target.hanime1')}</SelectItem>,
                <SelectItem key="generic">{t('exitIp.target.generic')}</SelectItem>,
                <SelectItem key="custom">{t('exitIp.target.customNew')}</SelectItem>,
                ...(snapshot?.presets || []).map((preset) => (
                  <SelectItem key={`preset:${preset.id}`} textValue={preset.name}>
                    {t('exitIp.target.presetItem', { name: preset.name })}
                  </SelectItem>
                ))
              ]}
            </Select>
            {targetSource === 'e-hentai' && (
              <div className="flex items-center text-sm md:col-span-2">
                <span className="text-default-500">
                  {t('exitIp.target.presetUrl', { url: 'https://e-hentai.org/' })}
                </span>
              </div>
            )}
            {targetSource === 'hanime1' && (
              <div className="flex items-center text-sm md:col-span-2">
                <span className="text-default-500">
                  {t('exitIp.target.presetUrl', { url: EXIT_IP_HANIME1_TARGET.url })}
                </span>
              </div>
            )}
            {showTargetForm && (
              <Input
                size="sm"
                label={t('exitIp.target.url')}
                placeholder="https://example.com/"
                isDisabled={anyRunning}
                value={targetUrl}
                onValueChange={setTargetUrl}
              />
            )}
          </div>

          {showTargetForm && (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                {targetSource !== 'generic' && (
                  <Input
                    size="sm"
                    label={t('exitIp.target.name')}
                    placeholder={t('exitIp.target.namePlaceholder')}
                    isDisabled={anyRunning}
                    value={targetName}
                    onValueChange={setTargetName}
                  />
                )}
                <Input
                  size="sm"
                  label={t('exitIp.target.ok')}
                  placeholder={t('exitIp.target.okPlaceholder')}
                  isDisabled={anyRunning}
                  value={targetOk}
                  onValueChange={setTargetOk}
                />
                <Input
                  size="sm"
                  label={t('exitIp.target.banned')}
                  placeholder={t('exitIp.target.bannedPlaceholder')}
                  isDisabled={anyRunning}
                  value={targetBanned}
                  onValueChange={setTargetBanned}
                />
                <Input
                  size="sm"
                  label={t('exitIp.target.blocked')}
                  placeholder={t('exitIp.target.blockedPlaceholder')}
                  isDisabled={anyRunning}
                  value={targetBlocked}
                  onValueChange={setTargetBlocked}
                />
              </div>
              <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-4">
                <Input
                  size="sm"
                  label={t('exitIp.target.okStatuses')}
                  placeholder={t('exitIp.target.okStatusesPlaceholder')}
                  isDisabled={anyRunning}
                  value={targetOkStatuses}
                  onValueChange={setTargetOkStatuses}
                />
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    isSelected={targetFollow}
                    isDisabled={anyRunning}
                    onValueChange={setTargetFollow}
                  >
                    {t('exitIp.target.followRedirects')}
                  </Switch>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    isSelected={targetCf}
                    isDisabled={anyRunning}
                    onValueChange={setTargetCf}
                  >
                    {t('exitIp.target.cfDetection')}
                  </Switch>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    color="primary"
                    variant="flat"
                    isLoading={savingPreset}
                    isDisabled={anyRunning}
                    onPress={() => {
                      void handleSavePreset()
                    }}
                  >
                    {targetSource.startsWith('preset:')
                      ? t('exitIp.presets.update')
                      : t('exitIp.presets.save')}
                  </Button>
                  {targetSource.startsWith('preset:') && (
                    <Button
                      size="sm"
                      variant="flat"
                      color="danger"
                      isLoading={busy === 'preset:delete'}
                      isDisabled={anyRunning || Boolean(busy)}
                      onPress={() => {
                        void handleDeletePreset()
                      }}
                    >
                      {t('exitIp.presets.delete')}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}

          <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-4">
            <Input
              size="sm"
              label={t('exitIp.inspect.url')}
              placeholder="https://example.com/"
              isDisabled={anyRunning}
              value={inspectUrl}
              onValueChange={setInspectUrl}
            />
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="flat"
                color="secondary"
                isLoading={inspecting}
                isDisabled={anyRunning || inspecting || !inspectUrl.trim()}
                onPress={() => {
                  void handleInspect()
                }}
              >
                {t('exitIp.inspect.button')}
              </Button>
            </div>
            {inspectResult && (
              <div className="text-sm md:col-span-2">
                {inspectResult.error ? (
                  <span className="text-danger">
                    {t('exitIp.inspect.failed')}: {inspectResult.error}
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 text-default-500">
                    <span>
                      {t('exitIp.inspect.status')}: HTTP {inspectResult.status ?? '—'}
                    </span>
                    {inspectResult.title && (
                      <span>
                        {t('exitIp.inspect.title')}: {inspectResult.title}
                      </span>
                    )}
                    <span>
                      {t('exitIp.inspect.via')}: {inspectResult.via}
                    </span>
                    {inspectResult.blocked && (
                      <Chip size="sm" color="warning" variant="flat">
                        {t('exitIp.inspect.blocked')}: {inspectResult.blockedReason}
                      </Chip>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </CardBody>
      </Card>

      <Card className="m-2">
        <CardBody className="gap-3">
          <div className="text-sm font-bold">{t('exitIp.single.title')}</div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Select
              size="sm"
              aria-label={t('exitIp.node')}
              label={t('exitIp.node')}
              disallowEmptySelection
              isDisabled={anyRunning}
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
            <Input
              size="sm"
              type="number"
              label={t('exitIp.timeout')}
              isDisabled={anyRunning}
              value={timeoutSeconds}
              onValueChange={setTimeoutSeconds}
            />
            <Input
              size="sm"
              type="number"
              label={t('exitIp.workers')}
              isDisabled={anyRunning}
              value={workers}
              onValueChange={setWorkers}
            />
            <div className="flex items-center gap-2 md:col-span-2">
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
        <CardBody className="gap-3">
          <div className="text-sm font-bold">{t('exitIp.auto.title')}</div>
          <div className="flex flex-wrap items-center gap-3">
            <Switch
              size="sm"
              isSelected={snapshot?.auto.enabled === true}
              isDisabled={Boolean(busy) || autoRunning}
              onValueChange={(value) => {
                void handleSetAuto({ enabled: value })
              }}
            >
              {t('exitIp.auto.enable')}
            </Switch>
            <div className="flex items-center gap-2">
              <Input
                size="sm"
                type="number"
                className="w-28"
                label={t('exitIp.auto.interval')}
                isDisabled={Boolean(busy) || autoRunning}
                value={intervalInput}
                onValueChange={setIntervalInput}
              />
              <Button
                size="sm"
                variant="flat"
                isDisabled={Boolean(busy) || autoRunning}
                onPress={() => {
                  void handleSetAuto({
                    intervalMinutes: Number(intervalInput) || EXIT_IP_DEFAULT_INTERVAL_MINUTES
                  })
                }}
              >
                {t('exitIp.auto.applyInterval')}
              </Button>
            </div>
            <Button
              size="sm"
              color="primary"
              variant="flat"
              isLoading={starting}
              isDisabled={anyRunning || starting || Boolean(busy)}
              onPress={() => {
                void handleScanAll()
              }}
            >
              {t('exitIp.auto.scanAll')}
            </Button>
            {autoRunning && (
              <Button
                size="sm"
                variant="flat"
                onPress={() => {
                  void handleCancelAutoScan()
                }}
              >
                {t('exitIp.cancel')}
              </Button>
            )}
            {snapshot?.auto.enabled && hasAutoPins && (
              <Button
                size="sm"
                variant="flat"
                isLoading={busy === 'patrol'}
                isDisabled={anyRunning || Boolean(busy)}
                onPress={() => {
                  void handlePatrolNow()
                }}
              >
                {t('exitIp.auto.patrolNow')}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-3 text-sm text-default-500">
            <span>{t('exitIp.auto.intervalHint')}</span>
            {snapshot?.patrol.running && (
              <span className="text-primary">{t('exitIp.auto.patrolling')}</span>
            )}
            {snapshot?.auto.lastRunAt ? (
              <span>
                {t('exitIp.auto.lastRun', {
                  time: formatTime(snapshot.auto.lastRunAt),
                  result: snapshot.auto.lastResult || '—'
                })}
              </span>
            ) : (
              <span>{t('exitIp.auto.neverRun')}</span>
            )}
            {snapshot?.auto.enabled && snapshot.patrol.nextRunAt > 0 && (
              <span>
                {t('exitIp.auto.nextRun', { time: formatTime(snapshot.patrol.nextRunAt) })}
              </span>
            )}
          </div>
          {autoSummary && (
            <div className={`text-sm ${autoJob?.state === 'error' ? 'text-danger' : ''}`}>
              {autoSummary}
              {autoJob?.currentHost ? (
                <span className="ml-2 font-mono text-default-500">{autoJob.currentHost}</span>
              ) : null}
            </div>
          )}
          {autoJob && autoJob.domains.length > 0 && (
            <div className="flex flex-col gap-2">
              {autoJob.domains.map((domain) => (
                <div key={domain.host} className="rounded-medium bg-default-100 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{domain.host}</span>
                    <Chip size="sm" color={DOMAIN_STATE_COLOR[domain.state]} variant="flat">
                      {t(`exitIp.auto.domainState.${domain.state}`)}
                    </Chip>
                    <span className="text-default-500">
                      {t('exitIp.auto.nodes', { nodes: domain.nodes.join(', ') })}
                    </span>
                    {domain.bestIp && (
                      <Chip size="sm" color="success" variant="flat">
                        {domain.source === 'manual'
                          ? t('exitIp.auto.manualKept', { ip: domain.bestIp })
                          : t('exitIp.auto.best', {
                              ip: domain.bestIp,
                              ms: domain.bestDelayMs ?? '—'
                            })}
                      </Chip>
                    )}
                    {domain.state === 'scanning' && (
                      <span className="text-default-500">{t('exitIp.discovering')}</span>
                    )}
                    {domain.state === 'probing' && (
                      <span className="text-default-500">
                        {t('exitIp.scanning', { done: domain.done, total: domain.total })}
                      </span>
                    )}
                    {domain.message && !domain.error && (
                      <span className="text-default-500">{domain.message}</span>
                    )}
                    {domain.error && <span className="text-danger">{domain.error}</span>}
                  </div>
                  {domain.pool.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {domain.pool.map((ip) => {
                        const item = domain.results[ip]
                        const state: ExitIpProbeState =
                          item?.state || (autoRunning ? 'pending' : 'pending')
                        return (
                          <Chip
                            key={ip}
                            size="sm"
                            color={RESULT_CHIP_COLOR[state]}
                            variant="flat"
                            title={item ? resultTitle(item) : ''}
                          >
                            <span className="font-mono">{ip}</span> ·{' '}
                            {item
                              ? item.state === 'pending'
                                ? t('exitIp.state.running')
                                : resultText(item)
                              : t('exitIp.state.pending')}
                          </Chip>
                        )
                      })}
                    </div>
                  )}
                </div>
              ))}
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
                isDisabled={anyRunning || Boolean(busy)}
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
                  className="flex flex-wrap items-start justify-between gap-2 rounded-medium bg-default-100 px-3 py-2 text-sm"
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{pin.host}</span>
                      <span>→</span>
                      <span className="font-mono">{pin.ip}</span>
                      <Chip
                        size="sm"
                        color={pin.source === 'auto' ? 'primary' : 'secondary'}
                        variant="flat"
                      >
                        {pin.source === 'auto'
                          ? t('exitIp.pins.sourceAuto')
                          : t('exitIp.pins.sourceManual')}
                      </Chip>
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
                      {pin.status === 'no-usable' && (
                        <Chip size="sm" color="danger" variant="flat">
                          {t('exitIp.pins.noUsable')}
                        </Chip>
                      )}
                      {pin.status === 'error' && (
                        <Chip size="sm" color="danger" variant="flat">
                          {t('exitIp.pins.error')}
                        </Chip>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-default-500">
                      {pin.targetName && (
                        <span>{t('exitIp.pins.target', { name: pin.targetName })}</span>
                      )}
                      {pin.delayMs !== null && (
                        <span>{t('exitIp.pins.delay', { ms: pin.delayMs })}</span>
                      )}
                      {pin.lastCheckAt > 0 && (
                        <span>
                          {t('exitIp.pins.lastCheck', {
                            time: formatTime(pin.lastCheckAt),
                            result: pin.lastCheckState
                              ? t(`exitIp.state.${pin.lastCheckState}`)
                              : '—'
                          })}
                        </span>
                      )}
                      {pin.lastSwitchAt > 0 && (
                        <span>
                          {t('exitIp.pins.lastSwitch', {
                            time: formatTime(pin.lastSwitchAt),
                            from: pin.lastSwitchFrom || '—',
                            to: pin.ip
                          })}
                        </span>
                      )}
                      {pin.lastSwitchReason && (
                        <span title={pin.lastSwitchReason}>
                          {t('exitIp.pins.switchReason')}: {pin.lastSwitchReason}
                        </span>
                      )}
                      {pin.lastError && <span className="text-danger">{pin.lastError}</span>}
                      {pin.lastCheckDetail && (
                        <span title={pin.lastCheckDetail} className="text-default-400">
                          {pin.lastCheckDetail}
                        </span>
                      )}
                      {pin.usedBy.length > 0 && (
                        <span>{t('exitIp.pins.usedBy', { groups: pin.usedBy.join(', ') })}</span>
                      )}
                      {pin.active !== null && (
                        <span>{t('exitIp.pins.egress', { ip: pin.egressIp || '—' })}</span>
                      )}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="flat"
                    color="danger"
                    isLoading={busy === `unpin:${pin.host}`}
                    isDisabled={anyRunning || Boolean(busy)}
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
                              isDisabled={anyRunning || Boolean(busy) || job.state === 'error'}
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
