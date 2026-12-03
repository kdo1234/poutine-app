#!/usr/bin/env node
// RULE-2: every generated file has a header and a check. Each step below regenerates its
// artifacts in memory and fails on drift; `generated-headers:check` (first) fails when a
// tracked `*.generated.*` file has no "Generated … Do not edit" header (or, for JSON, which
// can't hold one, isn't owned by one of these steps), and when a hand-written file is named
// `generated*`.
import { spawnSync } from 'node:child_process'
import { hostPlatform } from '../electron/platform/host.ts'

export const generatedChecks = [
  ['npm', ['run', 'generated-headers:check']],
  ['npm', ['run', 'rules:check']],
  ['npm', ['run', 'merge-bundle:check']],
  ['npm', ['run', 'quick-add-bundle:check']],
  ['npm', ['run', 'person-bundle:check']],
  ['npm', ['run', 'vault-identity-bundle:check']],
  ['npm', ['run', 'index-bundle:check']],
  ['npm', ['run', 'sqlite:check']],
  ['npm', ['run', 'libgit2:check']],
  ['npm', ['run', 'config:check']],
  ['npm', ['run', 'gitignore:check']],
  ['npm', ['run', 'exclusions:check']],
  ['npm', ['run', 'commitmsg:check']],
  ['npm', ['run', 'vault-format:check']],
  ['npm', ['run', 'vault-doc:check']],
  ['npm', ['run', 'log-redaction:check']],
  ['npm', ['run', 'restore-contract:check']],
  ['npm', ['run', 'permission-words:check']],
  ['npm', ['run', 'git-backup-names:check']],
  ['npm', ['run', 'runtime-internal-paths:check']],
  ['npm', ['run', 'native-contracts:check']],
  ['npm', ['run', 'remote-image:check']],
  ['npm', ['run', 'mobile-model-catalog:check']],
  ['npm', ['run', 'learn:pack:check']],
  ['npm', ['run', 'learn:spoken:check']],
  ['npm', ['run', 'learn:audio:check']],
  ['npm', ['run', 'learn:lab-fixtures:check']],
  ['npm', ['run', 'fsrs:vectors:check']],
]

if (import.meta.main) {
  // npm is npm.cmd on Windows. spawn cannot run a .cmd without a shell.
  const command = hostPlatform() === 'win32' ? 'npm.cmd' : 'npm'
  const shell = hostPlatform() === 'win32'
  for (const [, args] of generatedChecks) {
    const result = spawnSync(command, args, { stdio: 'inherit', shell })
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}
