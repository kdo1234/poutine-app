/**
 * L2: can this Mac be woken through a Bonjour sleep proxy?
 *
 * The helper's sync service is registered with mDNSResponder (NWListener service) and
 * stays registered through sleep, so when "Wake for network access" is on, macOS hands
 * its records to a sleep proxy on the network (Apple TV, HomePod, or a Pi running a
 * sleep-proxy server) before sleeping; the proxy keeps answering for the Mac and wakes
 * it when a paired device connects. This module only READS the state — `pmset -g`
 * (never changes a power setting) and a short `dns-sd -B _sleep-proxy._udp` browse —
 * and only when the owner asks (Settings → "Check").
 */
import { runCommand } from './commandRunner'
import type { SleepProxyStatus } from '../src/platform/lanBackgroundSyncTypes'
import { compareCodePoints } from '../src/domain/compareCodePoints'
import { markdownTextLines } from '../src/domain/markdownLineEndings'

export type { SleepProxyStatus }

export function parseWakeForNetworkAccess(pmsetOutput: string): boolean | null {
  const match = /^[^\S\r\n\u2028\u2029]*womp\s+(\d+)/mu.exec(pmsetOutput)
  return match ? match[1] !== '0' : null
}

/** `dns-sd -B` lines: `<time> Add|Rmv <flags> <if> <domain> <type> <instance>`. */
export function parseDnsSdBrowse(output: string): string[] {
  const present = new Map<string, number>()
  for (const line of markdownTextLines(output)) {
    const match = /^\s*\S+\s+(Add|Rmv)\s+\d+\s+\d+\s+\S+\s+_sleep-proxy\._udp\.\s+(.+)$/u.exec(line)
    if (!match) continue
    // Instance names carry a metric prefix ("70-35-60-63.1 Living Room").
    const rawName = match[2] ?? ''
    const name = (rawName.trimEnd() || rawName).replace(/^\d+-\d+-\d+-\d+\.\d+\s+/u, '')
    present.set(name, (present.get(name) ?? 0) + (match[1] === 'Add' ? 1 : -1))
  }
  return [...present.entries()].filter(([, count]) => count > 0).map(([name]) => name).sort(compareCodePoints)
}

export type CommandRunner = (command: 'pmset' | 'dns-sd') => Promise<string>

/**
 * pmset -g, and a 3 s dns-sd browse. dns-sd never exits on its own: its time limit ends the
 * browse (the output read so far is the answer), and the IN6 supervisor starts it in its own
 * process group, recorded, so a crash inside those 3 s leaves no browse running.
 */
const systemCommandRunner: CommandRunner = async (command) => {
  const result = command === 'pmset'
    ? await runCommand('/usr/bin/pmset', ['-g'], { timeoutMs: 5_000 })
    : await runCommand('/usr/bin/dns-sd', ['-B', '_sleep-proxy._udp', 'local.'], { timeoutMs: 3_000, supervised: 'sleep-proxy-browse' })
  return result.stdout
}

export async function checkSleepProxy(options: { run?: CommandRunner; now?: () => number } = {}): Promise<SleepProxyStatus> {
  const run = options.run ?? systemCommandRunner
  const now = options.now ?? Date.now
  // best-effort: a system status command that fails leaves that reading empty
  const [pmset, browse] = await Promise.all([run('pmset').catch(() => ''), run('dns-sd').catch(() => '')])
  const wakeForNetworkAccess = parseWakeForNetworkAccess(pmset)
  const proxies = parseDnsSdBrowse(browse)
  return { wakeForNetworkAccess, proxies, wakeable: wakeForNetworkAccess === true && proxies.length > 0, checkedAt: new Date(now()).toISOString() }
}
