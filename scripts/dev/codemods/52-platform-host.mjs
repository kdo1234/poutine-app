// One-shot (item 52): point production host-platform reads at hostPlatform().
// Dry run is the default. Apply with --apply. Does not touch tests.
import { readFileSync, writeFileSync } from 'node:fs'
import { splitLines } from '../../lib/splitLines.mjs'

const specifier = {
  'electron/hardenedGitEnv.ts': './platform/host.ts',
  'electron/processStartTime.ts': './platform/host.ts',
  'electron/codingAgentRuns.ts': './platform/host',
  'electron/main.ts': './platform/host',
  'electron/openFileHolders.ts': './platform/host.ts',
  'electron/codingAgentBinaries.ts': './platform/host',
  'electron/processSupervisor.ts': './platform/host',
  'electron/gitCommand.ts': './platform/host',
  'electron/downloadQuarantine.ts': './platform/host',
  'electron/sandboxBroker.ts': './platform/host',
  'electron/preload.ts': './platform/host',
  'electron/gitPrerequisite.ts': './platform/host',
  'electron/secretStore.ts': './platform/host',
  'electron/testFixtures/sandboxTestRuntime.ts': '../platform/host',
  'electron/components/componentsHost.ts': '../platform/host',
  'src/learn/listening/audioCache.ts': '../../../electron/platform/host.ts',
  'scripts/electron-launch.mjs': '../electron/platform/host.ts',
  'scripts/dev-server-manager.mjs': '../electron/platform/host.ts',
  'scripts/lib/gatePasses.mjs': '../../electron/platform/host.ts',
  'scripts/lib/esbuildExitLog.mjs': '../../electron/platform/host.ts',
  'scripts/lib/vitestWatch.mjs': '../../electron/platform/host.ts',
}

const apply = process.argv.includes('--apply')
let files = 0
let reads = 0

for (const [rel, from] of Object.entries(specifier)) {
  let text = readFileSync(rel, 'utf8')
  const before = text
  const token = ['process', 'platform'].join('.')
  if (rel === 'electron/processStartTime.ts') {
    const local = `\nfunction hostPlatform(): NodeJS.Platform {\n  return ${token}\n}\n`
    text = text.replace(local, '\n')
  }
  const hits = text.split(token).length - 1
  text = text.replaceAll(token, 'hostPlatform()')
  const importLine = `import { hostPlatform } from '${from}'\n`
  if (!text.includes(importLine) && !text.includes(`from '${from}'`)) {
    const lines = splitLines(text)
    let last = -1
    for (let i = 0; i < Math.min(lines.length, 120); i++) {
      const line = lines[i]
      if (!line.startsWith('import ')) continue
      // A multi-line `import {` is not a finished statement.
      if (line.trim() === 'import {' || line.trim() === 'import type {') continue
      last = i
    }
    if (last < 0) throw new Error(`no import in ${rel}`)
    lines.splice(last + 1, 0, importLine.trimEnd())
    text = lines.join('\n')
  }
  reads += hits
  if (text === before) continue
  files += 1
  console.log(`${apply ? 'write' : 'would write'} ${rel} (${hits} reads)`)
  if (apply) writeFileSync(rel, text)
}

console.log(`${apply ? 'wrote' : 'would write'} ${files} files, ${reads} reads`)
