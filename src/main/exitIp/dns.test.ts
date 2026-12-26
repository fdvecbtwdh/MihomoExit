import { describe, expect, it } from 'vitest'
import {
  buildDnsQuery,
  decodeDnsName,
  encodeDnsName,
  parseDnsARecords,
  parseDnsResponse,
  parseDohAnswers,
  udpCollectExitIps
} from './dns'

function makeAResponse(qname: string, ips: string[], id = 0x1234): Buffer {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(id, 0)
  header.writeUInt16BE(0x8180, 2)
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(ips.length, 6)
  const question = Buffer.concat([encodeDnsName(qname), Buffer.from([0, 1, 0, 1])])
  const answers = ips.map((ip) => {
    const rr = Buffer.alloc(16)
    rr.writeUInt16BE(0xc00c, 0) // 指向问题里的域名
    rr.writeUInt16BE(1, 2)
    rr.writeUInt16BE(1, 4)
    rr.writeUInt32BE(60, 6)
    rr.writeUInt16BE(4, 10)
    ip.split('.').forEach((part, index) => {
      rr[12 + index] = Number(part)
    })
    return rr
  })
  return Buffer.concat([header, question, ...answers])
}

describe('dns packet helpers', () => {
  it('encodes and builds a DNS A query', () => {
    expect(encodeDnsName('vip7.alidns.com')).toEqual(
      Buffer.from([
        4, 0x76, 0x69, 0x70, 0x37, 6, 0x61, 0x6c, 0x69, 0x64, 0x6e, 0x73, 3, 0x63, 0x6f, 0x6d, 0
      ])
    )
    const query = buildDnsQuery('a.b', 1, 0xbeef)
    expect(query.readUInt16BE(0)).toBe(0xbeef)
    expect(query.readUInt16BE(2)).toBe(0x0100)
    expect(query.readUInt16BE(4)).toBe(1)
    expect(query.subarray(12, 17)).toEqual(Buffer.from([1, 0x61, 1, 0x62, 0]))
    expect(query.readUInt16BE(17)).toBe(1)
    expect(query.readUInt16BE(19)).toBe(1)
    expect(() => encodeDnsName('')).toThrow()
  })

  it('parses A records with compression pointers and dedupes', () => {
    const raw = makeAResponse('node.example.com', ['20.3.97.97', '20.230.246.46', '20.3.97.97'])
    const parsed = parseDnsResponse(raw)
    expect(parsed.id).toBe(0x1234)
    expect(parsed.questions[0].name).toBe('node.example.com')
    expect(parsed.answers).toHaveLength(3)
    expect(parsed.answers[0].name).toBe('node.example.com')
    expect(parseDnsARecords(raw)).toEqual(['20.3.97.97', '20.230.246.46'])
  })

  it('rejects truncated packets', () => {
    expect(() => parseDnsResponse(Buffer.from([1, 2, 3]))).toThrow()
    expect(() => decodeDnsName(Buffer.from([0xc0]), 0)).toThrow()
  })

  it('parses DoH answers with numeric or string record types', () => {
    const payload = {
      Answer: [
        { name: 'vip7.alidns.com.', type: 1, data: '203.107.6.88' },
        { name: 'vip7.alidns.com.', type: 'A', data: '203.107.6.88' },
        { name: 'vip7.alidns.com.', type: 'A', data: 'not-an-ip' },
        { name: 'vip7.alidns.com.', type: 'NS', data: 'ns1.alidns.com.' }
      ]
    }
    expect(parseDohAnswers(payload, 'A')).toEqual(['203.107.6.88'])
    expect(parseDohAnswers(payload, 'NS')).toEqual(['ns1.alidns.com'])
    expect(parseDohAnswers(null)).toEqual([])
  })

  it('returns no results for empty or invalid nameservers', async () => {
    expect(await udpCollectExitIps([], 'node.example.com')).toEqual([])
    expect(await udpCollectExitIps(['not-an-ip'], 'node.example.com')).toEqual([])
    expect(
      await udpCollectExitIps(['127.0.0.1'], 'node.example.com', {
        maxQueries: 0,
        shouldStop: () => true
      })
    ).toEqual([])
  })
})
