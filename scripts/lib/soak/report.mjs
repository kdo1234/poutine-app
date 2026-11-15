// JSON + Markdown summary of a soak run.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function uniqueFindings(checkpoints) {
  const seen = new Map()
  for (const checkpoint of checkpoints) {
    for (const finding of checkpoint.findings) {
      const key = `${finding.check}|${finding.path ?? ''}|${finding.detail}`
      const entry = seen.get(key) ?? { ...finding, firstCheckpoint: checkpoint.index, count: 0 }
      entry.count += 1
      seen.set(key, entry)
    }
  }
  return [...seen.values()]
}

function table(headers, rows) {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n')
}

export function renderMarkdown(summary) {
  const lines = []
  lines.push(`# Sync soak — ${summary.mode} — ${summary.passed ? 'PASS' : 'FAIL'}`, '')
  lines.push(`- Run: \`${summary.runId}\` (seed ${summary.seed}), ${summary.startedAt} → ${summary.finishedAt}`)
  lines.push(`- Wall clock: ${summary.wallMinutes} min (ops phase ${summary.opsMinutes} min); commit \`${summary.gitSha}\``)
  lines.push(`- Peers: ${summary.peers.map((peer) => `${peer.id} (${peer.instances} helper launch${peer.instances === 1 ? '' : 'es'})`).join(', ')}${summary.sim ? `; simulators: iPhone ${summary.sim.iphoneUdid}, Watch ${summary.sim.watchUdid}` : '; simulators: not used'}`)
  lines.push(`- Operations: ${summary.ops.total} (${Object.entries(summary.ops.byKind).map(([kind, stats]) => `${kind} ${stats.ok}/${stats.count}`).join(', ')})`)
  if (summary.ops.conflicts) lines.push(`- Conflicts: ${summary.ops.conflicts.seen} seen (${summary.ops.conflicts.unexpected} unexpected), ${summary.ops.conflicts.resolved} resolved by the simulated user`)
  lines.push(`- Acknowledged writes: ${summary.ledger.acknowledgedWrites}; owned files ${summary.ledger.liveOwnedFiles} live / ${summary.ledger.deletedOwnedFiles} deleted; captures ${summary.ledger.captures}`)
  if (summary.loadPausedSeconds) lines.push(`- Paused ${summary.loadPausedSeconds} s while the 1-minute load was above ${summary.options?.maxLoad}`)
  lines.push('')
  lines.push('## Failures', '')
  if (summary.failures.length === 0) lines.push('None.')
  for (const failure of summary.failures) lines.push(`- ${failure}`)
  lines.push('', '## Checkpoints', '')
  lines.push(table(['#', 'at (min)', 'converged', 'sync rounds', 'converge s', 'heads equal', 'files', 'conflicts (inbox)', 'findings', 'idle CPU max %'], summary.checkpoints.map((checkpoint) => [
    checkpoint.index, checkpoint.atMinutes, checkpoint.converged ? 'yes' : '**no**', checkpoint.rounds, checkpoint.convergeSeconds,
    checkpoint.headsEqual ? 'yes' : 'no', checkpoint.trackedFiles, checkpoint.conflictEntries, checkpoint.findings.length, checkpoint.idleCpuMaxPercent,
  ])))
  lines.push('', '## Findings', '')
  if (summary.findings.length === 0) lines.push('None.')
  for (const finding of summary.findings) lines.push(`- **${finding.check}** ${finding.path ? `\`${finding.path}\` ` : ''}— ${finding.detail} (from checkpoint ${finding.firstCheckpoint}, seen ${finding.count}×)`)
  lines.push('', '## Resources (per process lifetime, after warm-up)', '')
  lines.push(table(['process', 'minutes', 'RSS start→end MB', 'RSS max MB', 'RSS slope MB/h', 'CPU mean %', 'CPU first→last third %', 'CPU slope %/h'], summary.resources.map((entry) => [
    entry.key, entry.minutes, `${entry.rssStartMb}→${entry.rssEndMb}`, entry.rssMaxMb, entry.rssSlopeMbPerHour, entry.cpuMeanPercent, `${entry.cpuFirstThirdPercent}→${entry.cpuLastThirdPercent}`, entry.cpuSlopePercentPerHour,
  ])))
  if (summary.sim) {
    lines.push('', '## Simulator leg', '')
    lines.push(`- ${summary.sim.coverage}`)
    lines.push(`- Stats: ${Object.entries(summary.sim.stats).map(([key, value]) => `${key} ${value}`).join(', ')}`)
    for (const note of summary.sim.notes) lines.push(`- ${note}`)
  }
  lines.push('', '## Network', '')
  lines.push(`- Links: ${summary.network.links}; connections ${summary.network.connections}, refused while down ${summary.network.refused}, cuts ${summary.network.cuts}, ${summary.network.megabytes} MB proxied`)
  lines.push('')
  return lines.join('\n')
}

export function writeSummary(outDir, summary) {
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
  writeFileSync(join(outDir, 'summary.md'), renderMarkdown(summary))
}
