import { describe, expect, it } from 'vitest'
import { checkSleepProxy, parseDnsSdBrowse, parseWakeForNetworkAccess } from './sleepProxyStatus'

const pmsetOutput = `System-wide power settings:
 SleepDisabled		0
Currently in use:
 standby              1
 Sleep On Power Button 1
 womp                 1
 hibernatemode        3
 powernap             1
`

const dnsSdOutput = `Browsing for _sleep-proxy._udp
DATE: ---Sun 27 Sep 2026---
 2:05:10.123  ...STARTING...
Timestamp     A/R    Flags  if Domain               Service Type         Instance Name
 2:05:10.456  Add        3   4 local.               _sleep-proxy._udp.   70-35-60-63.1 Living Room
 2:05:10.457  Add        2   4 local.               _sleep-proxy._udp.   10-34-43-53.1 Kitchen HomePod
 2:05:10.500  Rmv        0   4 local.               _sleep-proxy._udp.   10-34-43-53.1 Kitchen HomePod
 2:05:10.600  Add        2  14 local.               _sleep-proxy._udp.   70-35-60-63.1 Living Room
`

describe('Bonjour sleep proxy status (L2)', () => {
  it('reads "Wake for network access" (womp) from pmset without changing anything', () => {
    expect(parseWakeForNetworkAccess(pmsetOutput)).toBe(true)
    expect(parseWakeForNetworkAccess(pmsetOutput.replace('womp                 1', 'womp                 0'))).toBe(false)
    expect(parseWakeForNetworkAccess('no such line')).toBeNull()
  })

  it('lists the sleep proxies currently on the network (adds minus removes, de-duplicated)', () => {
    expect(parseDnsSdBrowse(dnsSdOutput)).toEqual(['Living Room'])
  })

  it('is wakeable via a sleep proxy only with womp on and a proxy present', async () => {
    const run = (outputs: Record<string, string>) => async (command: string) => outputs[command] ?? ''
    const on = await checkSleepProxy({ run: run({ pmset: pmsetOutput, 'dns-sd': dnsSdOutput }), now: () => 0 })
    expect(on).toEqual({ wakeForNetworkAccess: true, proxies: ['Living Room'], wakeable: true, checkedAt: '1970-01-01T00:00:00.000Z' })
    const noProxy = await checkSleepProxy({ run: run({ pmset: pmsetOutput, 'dns-sd': '' }), now: () => 0 })
    expect(noProxy.wakeable).toBe(false)
    const wompOff = await checkSleepProxy({ run: run({ pmset: pmsetOutput.replace('womp                 1', 'womp                 0'), 'dns-sd': dnsSdOutput }), now: () => 0 })
    expect(wompOff.wakeable).toBe(false)
  })
})

describe('sleep proxy parsing edges', () => {
  it('reads womp after leading blanks and not across lines', () => {
    expect(parseWakeForNetworkAccess('  \t womp 1')).toBe(true)
    expect(parseWakeForNetworkAccess('x\n\n  womp 0\n')).toBe(false)
    expect(parseWakeForNetworkAccess('womp\n1')).toBe(true)
    expect(parseWakeForNetworkAccess(`${'\n'.repeat(100_000)}x`)).toBeNull()
  })

  it('keeps an instance name without its trailing blanks', () => {
    const line = (tail: string) => `12:00:00.000  Add  3  4 local. _sleep-proxy._udp. ${tail}`
    expect(parseDnsSdBrowse(line('70-35-60-63.1 Living Room  \t'))).toEqual(['Living Room'])
    expect(parseDnsSdBrowse(line('Den'))).toEqual(['Den'])
    expect(parseDnsSdBrowse(`${line('Den')}\n${line('Den').replace('Add', 'Rmv')}`)).toEqual([])
    expect(parseDnsSdBrowse(line(' '.repeat(100_000)))).toHaveLength(1)
  })
})
