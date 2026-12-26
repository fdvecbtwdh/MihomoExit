import { describe, expect, it } from 'vitest'
import {
  buildExitIpProbeConfig,
  collectExitIpGroups,
  collectExitIpNodes,
  findExitIpNode,
  isDomainName,
  mergeExitIpHosts,
  normalizeHost,
  normalizeIpv4
} from './config'

const baseConfig = () => ({
  'mixed-port': 7890,
  'external-controller': '127.0.0.1:9090',
  secret: 's',
  listeners: [{ name: 'old', type: 'mixed', port: 1, proxy: 'x' }],
  tun: { enable: true, stack: 'mixed' },
  dns: { enable: true, listen: '0.0.0.0:53', nameserver: ['223.5.5.5'] },
  hosts: { 'dns.alidns.com': '223.5.5.5' },
  proxies: [
    { name: 'node-a', type: 'tuic', server: 'a.example.com', port: 443, uuid: 'u' },
    { name: 'node-b', type: 'tuic', server: '20.3.97.97', port: 443, uuid: 'u' }
  ],
  'proxy-groups': [
    { name: 'Proxy', type: 'select', proxies: ['node-a', 'node-b', 'DIRECT'] },
    { name: 'Auto', type: 'url-test', proxies: ['node-a'] }
  ]
})

describe('domain / ip validation', () => {
  it('accepts hostnames and rejects addresses', () => {
    expect(isDomainName('a.example.com')).toBe(true)
    expect(isDomainName('US-1.example.co.uk')).toBe(true)
    expect(isDomainName('20.3.97.97')).toBe(false)
    expect(isDomainName('localhost')).toBe(false)
    expect(isDomainName('-bad.example.com')).toBe(false)
    expect(isDomainName('bad_label.example.com')).toBe(false)
    expect(isDomainName(123)).toBe(false)
  })

  it('normalizes host and ipv4', () => {
    expect(normalizeHost(' Node.Example.COM. ')).toBe('node.example.com')
    expect(normalizeIpv4(' 20.3.97.97 ')).toBe('20.3.97.97')
    expect(() => normalizeHost('1.2.3.4')).toThrow()
    expect(() => normalizeIpv4('1.2.3')).toThrow()
  })
})

describe('collectExitIpNodes / groups', () => {
  it('collects nodes with their domain host', () => {
    const nodes = collectExitIpNodes(baseConfig())
    expect(nodes).toEqual([
      { name: 'node-a', type: 'tuic', server: 'a.example.com', host: 'a.example.com' },
      { name: 'node-b', type: 'tuic', server: '20.3.97.97', host: '' }
    ])
    expect(findExitIpNode(baseConfig(), 'node-a')?.host).toBe('a.example.com')
    expect(findExitIpNode(baseConfig(), 'missing')).toBeUndefined()
    expect(collectExitIpNodes(null)).toEqual([])
  })

  it('keeps only real node members in groups', () => {
    const nodes = collectExitIpNodes(baseConfig())
    expect(collectExitIpGroups(baseConfig(), nodes)).toEqual([
      { name: 'Proxy', type: 'select', members: ['node-a', 'node-b'] },
      { name: 'Auto', type: 'url-test', members: ['node-a'] }
    ])
  })
})

describe('buildExitIpProbeConfig', () => {
  it('clones the node per candidate IP and adds listeners without touching the base config', () => {
    const base = baseConfig()
    const snapshot = JSON.stringify(base)
    const config = buildExitIpProbeConfig(
      base,
      'node-a',
      ['20.3.97.97', '20.230.246.46'],
      [18001, 18002]
    )
    expect(JSON.stringify(base)).toBe(snapshot)
    expect(config['mixed-port']).toBeUndefined()
    expect(config['external-controller']).toBeUndefined()
    expect(config.secret).toBeUndefined()
    expect(config['allow-lan']).toBe(false)
    expect(config['log-level']).toBe('warning')
    expect(config.tun).toEqual({ enable: false })
    expect((config.dns as Record<string, unknown>).listen).toBeUndefined()
    expect((config.dns as Record<string, unknown>).nameserver).toEqual(['223.5.5.5'])
    const proxies = config.proxies as Record<string, unknown>[]
    const clones = proxies.slice(0, 2)
    expect(clones.map((clone) => clone.server)).toEqual(['20.3.97.97', '20.230.246.46'])
    expect(clones[0].uuid).toBe('u')
    expect(clones[0].type).toBe('tuic')
    expect(clones[0].name).not.toBe('node-a')
    expect(proxies.slice(2).map((proxy) => proxy.name)).toEqual(['node-a', 'node-b'])
    expect(config.listeners).toEqual([
      {
        name: '__exit_ip_listener_0',
        type: 'mixed',
        port: 18001,
        listen: '127.0.0.1',
        proxy: clones[0].name
      },
      {
        name: '__exit_ip_listener_1',
        type: 'mixed',
        port: 18002,
        listen: '127.0.0.1',
        proxy: clones[1].name
      }
    ])
  })

  it('avoids clone name collisions with existing proxies', () => {
    const base = baseConfig()
    ;(base.proxies as Record<string, unknown>[]).push({ name: '__exit_ip_0', type: 'direct' })
    const config = buildExitIpProbeConfig(base, 'node-a', ['20.3.97.97'], [18001])
    const proxies = config.proxies as Record<string, unknown>[]
    expect(proxies[0].name).not.toBe('__exit_ip_0')
    expect(proxies[0].name).toBe('__exit_ip__0')
  })

  it('throws when the node or inputs are invalid', () => {
    expect(() => buildExitIpProbeConfig(baseConfig(), 'missing', ['1.2.3.4'], [1])).toThrow()
    expect(() => buildExitIpProbeConfig(baseConfig(), 'node-a', ['1.2.3.4'], [])).toThrow()
    expect(() => buildExitIpProbeConfig(null, 'node-a', [], [])).toThrow()
  })
})

describe('mergeExitIpHosts', () => {
  it('returns the original profile when there are no pins', () => {
    const profile = { proxies: [] }
    expect(mergeExitIpHosts(profile, {})).toBe(profile)
  })

  it('merges pins while keeping existing hosts and skipping invalid entries', () => {
    const profile = { hosts: { 'dns.alidns.com': '223.5.5.5', 'a.example.com': '1.1.1.1' } }
    const merged = mergeExitIpHosts(profile, {
      'A.example.com.': '20.3.97.97',
      'b.example.com': '20.230.246.46',
      bad_host: '1.2.3.4',
      'c.example.com': 'not-ip'
    })
    expect(merged.hosts).toEqual({
      'dns.alidns.com': '223.5.5.5',
      'a.example.com': '20.3.97.97',
      'b.example.com': '20.230.246.46'
    })
    expect(profile.hosts['a.example.com']).toBe('1.1.1.1')
  })

  it('creates hosts when the profile has none', () => {
    const merged = mergeExitIpHosts({ proxies: [] }, { 'a.example.com': '20.3.97.97' })
    expect(merged.hosts).toEqual({ 'a.example.com': '20.3.97.97' })
  })
})
