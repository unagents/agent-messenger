import { describe, expect, it } from 'vitest'
import { toClientOptions, toMessengerOptions } from '../src/runtime/server/lib/options'

describe('toClientOptions', () => {
  it('maps a full config', () => {
    expect(toClientOptions({ name: 'n', summary: 's', brokers: ['http://a', 'http://b'], autoStartBroker: true })).toEqual({
      name: 'n',
      summary: 's',
      brokers: ['http://a', 'http://b'],
      autoStartBroker: true,
    })
  })

  it('maps empty name / summary to undefined', () => {
    const o = toClientOptions({ name: '', summary: '', brokers: [], autoStartBroker: false })
    expect(o.name).toBeUndefined()
    expect(o.summary).toBeUndefined()
  })

  it('maps non-string name to undefined', () => {
    expect(toClientOptions({ name: 5 }).name).toBeUndefined()
  })

  it('maps an empty brokers array to undefined (keeps the config-file stage)', () => {
    expect(toClientOptions({ brokers: [] }).brokers).toBeUndefined()
  })

  it('drops empty entries from brokers arrays', () => {
    expect(toClientOptions({ brokers: ['http://a', '', '  '] }).brokers).toEqual(['http://a'])
  })

  it('splits a comma separated brokers string and trims', () => {
    expect(toClientOptions({ brokers: 'a, b' }).brokers).toEqual(['a', 'b'])
  })

  it('maps other brokers types to undefined', () => {
    expect(toClientOptions({ brokers: 3 }).brokers).toBeUndefined()
  })

  it('accepts true and "true" for autoStartBroker only', () => {
    expect(toClientOptions({ autoStartBroker: true }).autoStartBroker).toBe(true)
    expect(toClientOptions({ autoStartBroker: 'true' }).autoStartBroker).toBe(true)
    expect(toClientOptions({ autoStartBroker: 'false' }).autoStartBroker).toBe(false)
    expect(toClientOptions({ autoStartBroker: 1 }).autoStartBroker).toBe(false)
    expect(toClientOptions({}).autoStartBroker).toBe(false)
  })

  it('never passes env / log / config / notifier', () => {
    const o = toClientOptions({ name: 'n' }) as Record<string, unknown>
    for (const k of ['env', 'log', 'config', 'notifier']) expect(k in o).toBe(false)
  })

  it('tolerates undefined / null config', () => {
    expect(toClientOptions(undefined).autoStartBroker).toBe(false)
    expect(toClientOptions(null).brokers).toBeUndefined()
  })
})

describe('toMessengerOptions: protocols (= set_protocol before connect, design 6.2 / UC3 reading 7)', () => {
  it('maps { protocol, version, name, ref } to core protocols (protocol key)', () => {
    expect(toMessengerOptions({ protocols: [{ protocol: 'repo/bantou', version: '3.0.0', name: 'b', ref: 'main' }] }).protocols).toEqual([
      { protocol: 'repo/bantou', version: '3.0.0', name: 'b', ref: 'main' },
    ])
  })

  it('accepts repo as the older key and plain strings', () => {
    expect(toMessengerOptions({ protocols: [{ repo: 'a' }, 'b'] }).protocols).toEqual([{ protocol: 'a' }, { protocol: 'b' }])
  })

  it('reads a JSON string (NUXT_MESSENGER_PROTOCOLS) and a comma list', () => {
    expect(toMessengerOptions({ protocols: '[{"protocol":"a","version":"1.0.0"}]' }).protocols).toEqual([{ protocol: 'a', version: '1.0.0' }])
    expect(toMessengerOptions({ protocols: 'a, b' }).protocols).toEqual([{ protocol: 'a' }, { protocol: 'b' }])
  })

  it('drops entries without protocol and leaves protocols out when empty', () => {
    expect(toMessengerOptions({ protocols: [{ version: '1' }, null, 3] }).protocols).toBeUndefined()
    expect('protocols' in toMessengerOptions({ protocols: [] })).toBe(false)
    expect('protocols' in toMessengerOptions({})).toBe(false)
  })
})
