#!/usr/bin/env node
/**
 * Item 41 C1: rename the stored provider id `litellm` to `openaiCompatible`.
 * The old id is dropped. There is no alias and no fallback reader.
 *
 *   node scripts/dev/codemods/41-c1-openai-compatible.mjs
 *   node scripts/dev/codemods/41-c1-openai-compatible.mjs --write
 *
 * Generated kind blocks, the routine JSON schema, parity snapshots and Swift
 * bundles are left for their generators. Learn packs and the LiteLLM product
 * name (the later router) stay.
 */
import { execFileSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const skippedPrefixes = [
  'sandbox/',
  'packs/',
  'public/',
  'ios/App/',
  'src/learn/',
  'docs/audits/',
  'docs/learn/',
]

const skippedFiles = new Set([
  'scripts/dev/codemods/41-c1-openai-compatible.mjs',
  'scripts/dev/codemods/41-c1-openai-compatible.test.mjs',
  'src/domain/objectSchemas.ts',
  'shared/poutine-rules/objects/routine.v1.schema.json',
])

export function skipProviderRename(rel) {
  if (skippedFiles.has(rel)) return true
  if (skippedPrefixes.some((prefix) => rel.startsWith(prefix))) return true
  if (rel.endsWith('.generated.swift') || rel.endsWith('.generated.ts') || rel.endsWith('.generated.json')) return true
  if (rel.includes('/__snapshots__/')) return true
  return false
}

/** Copy the script can decide: the id's display name, not the LiteLLM product. */
const phrases = [
  ['; the id is kept for vault/settings compatibility', ''],
  [', kept for vault/settings compatibility', ''],
  ["openaiCompatible: 'LiteLLM'", "openaiCompatible: 'OpenAI-compatible'"],
  ['LiteLLM stopped with an error', 'OpenAI-compatible stopped with an error'],
  ['Azure, LiteLLM, Ollama', 'Azure, an OpenAI-compatible endpoint, Ollama'],
  ['OpenAI, LiteLLM, Azure', 'OpenAI, an OpenAI-compatible endpoint, Azure'],
  [
    'uses bearer auth for OpenAI/LiteLLM and api-key for Azure',
    'uses bearer auth for OpenAI and an OpenAI-compatible endpoint, and api-key for Azure',
  ],
  [
    'refuses a missing OpenAI or Azure key and still sends LiteLLM without one once main approves the origin',
    'refuses a missing OpenAI or Azure key and still sends an OpenAI-compatible endpoint without one once main approves the origin',
  ],
  [
    "OpenAI-compatible endpoint key on LiteLLM's 4000 or Ollama's 11434",
    "OpenAI-compatible endpoint key on port 4000 or Ollama's 11434",
  ],
  [
    "(LiteLLM proxy 4000, Ollama's OpenAI-compatible API",
    "(an OpenAI-compatible endpoint on 4000, Ollama's OpenAI-compatible API",
  ],
  ['only LiteLLM ports 4000 and 11434', 'only the OpenAI-compatible endpoint ports 4000 and 11434'],
  ['OpenAI/LiteLLM/Azure', 'OpenAI, an OpenAI-compatible endpoint, or Azure'],
  ['LiteLLM, or local Ollama/MLX', 'an OpenAI-compatible endpoint, or local Ollama/MLX'],
  ['LiteLLM 4000 or Ollama 11434', 'port 4000 or Ollama 11434'],
  [
    'has eight kinds: `openai`\n(any OpenAI-compatible endpoint), `openaiCompatible`',
    'has eight kinds: `openai`, `openaiCompatible`\n(any OpenAI-compatible endpoint)',
  ],
  [
    "hint: 'Sent as a bearer token to the configured OpenAI-compatible endpoint (vLLM, LM Studio, llama.cpp, a proxy…).'",
    "hint: 'Sent as a bearer token to the OpenAI-compatible base URL configured for the model.'",
  ],
  [
    "['agent', 'anthropic', 'azure', 'claude-code', 'codex', 'copilot', 'openaiCompatible', 'openai']",
    "['agent', 'anthropic', 'azure', 'claude-code', 'codex', 'copilot', 'openai', 'openaiCompatible']",
  ],
]

export function renameProviderId(text, rel) {
  if (skipProviderRename(rel)) return text
  let next = text.replaceAll('apiKey_litellm', 'apiKey_openaiCompatible')
  next = next.replace(/\blitellm\b/g, 'openaiCompatible')
  for (const [from, to] of phrases) next = next.replaceAll(from, to)
  return next
}

function trackedFiles() {
  const out = execFileSync(gitBin, ['ls-files', '-z'], { cwd: repoRoot })
  return out.toString('utf8').split('\0').filter(Boolean)
}

function main() {
  const write = process.argv.includes('--write')
  const changed = []
  for (const rel of trackedFiles()) {
    if (skipProviderRename(rel)) continue
    if (!/\.(ts|tsx|mjs|js|swift|json|toml|yaml|yml|md)$/.test(rel)) continue
    const full = path.join(repoRoot, rel)
    let before
    try { before = fs.readFileSync(full, 'utf8') } catch {
      // best-effort: a file that cannot be read is skipped
      continue
    }
    const after = renameProviderId(before, rel)
    if (after === before) continue
    changed.push(rel)
    if (write) fs.writeFileSync(full, after)
  }
  console.log(`${changed.length} files ${write ? 'wrote' : 'would change'}`)
  const summary = path.join(tmpdir(), 'c1-renamed.txt')
  fs.mkdirSync(path.dirname(summary), { recursive: true })
  fs.writeFileSync(summary, `${changed.join('\n')}\n`)
}

if (import.meta.main) main()
