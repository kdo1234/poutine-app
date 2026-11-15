#!/usr/bin/env node
// Thin alias: `npm run learn:pack:build` (scripts/learn-pack-build.mjs) is
// now the single source of truth for staging the Learn python runtime into
// public/learn/ *and* writing public/learn/manifest.json (design doc §4/§9,
// S12a "staging consolidation" — this script used to own the manifest half
// on its own, staggered from the pack build's file-copy half). Kept as a
// script (rather than deleted outright) only so any external tooling or
// muscle-memory invoking `npm run learn:stage-python` still works.
//
// Usage: node scripts/learn-stage-python.mjs

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const result = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'learn-pack-build.mjs')], {
  stdio: 'inherit',
  cwd: repoRoot,
})
process.exit(result.status ?? 1)
