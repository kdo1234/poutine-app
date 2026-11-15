#!/usr/bin/env node
// scripts/dev/opencode-guard.mjs - OpenCode's wrapper for scripts/dev/wait-loop-guard.mjs.
// The plugin at .opencode/plugins/poutine-guard.js spawns this with {"tool","args"} on stdin.
// A bash or shell call is checked as a shell command. write, edit, read, patch and apply_patch
// are checked by path.
// Exit 0 allows. Exit 2 refuses, with the reason on stderr. Bad input and a guard that does not
// run also exit 2: this wrapper fails closed, because OpenCode has no hook entry that can do it.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const guard = resolve(root, 'scripts/dev/wait-loop-guard.mjs')

/** The wait-loop-guard event for one OpenCode tool call, or null when the call has nothing to check. */
export function eventForTool(tool, args) {
  const fields = args && typeof args === 'object' ? args : {}
  if (tool === 'bash' || tool === 'shell') {
    const command = fields.command
    if (typeof command !== 'string') return null
    return { tool_input: { command } }
  }
  if (tool === 'apply_patch' || tool === 'patch') {
    const text = typeof fields.patchText === 'string' ? fields.patchText
      : typeof fields.patch === 'string' ? fields.patch : ''
    const patchPath = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm
    const input = {}
    let n = 0
    for (const match of text.matchAll(patchPath)) input[`path${n++}`] = (match[1] || match[2]).trim()
    return n ? { tool_input: input } : null
  }
  if (tool === 'write' || tool === 'edit' || tool === 'read') {
    const path = fields.filePath ?? fields.file_path ?? fields.filepath ?? fields.path
    if (typeof path !== 'string') return null
    return { tool_input: { path } }
  }
  return null
}

/**
 * Problems in a tracked opencode.json's permission.external_directory. A `*` in OpenCode's matcher becomes
 * `.*` and crosses `/`, so an allow that starts with `*` or has a `*` before a path separator matches any
 * path containing the rest (/tmp/poutine-run/..). An `{env:...}` pattern becomes `/**` when the variable is
 * unset. The run folder allow is per machine (scripts/dev/opencode-local-config.sh), never tracked.
 */
export function externalDirectoryProblems(config) {
  const rules = config?.permission?.external_directory
  if (!rules || typeof rules !== 'object') return []
  const problems = []
  for (const [pattern, action] of Object.entries(rules)) {
    if (pattern.includes('{env:')) problems.push(`external_directory pattern ${pattern} uses {env:...}: an unset variable becomes /**`)
    if (action !== 'allow') continue
    const star = pattern.indexOf('*')
    if (star !== -1 && (star === 0 || pattern.indexOf('/', star) !== -1)) {
      problems.push(`external_directory allow ${pattern} has a * before a path separator: * crosses / and matches any path containing the rest`)
    }
  }
  return problems
}

function main() {
  if (process.argv[2] === '--check-config') {
    const problems = externalDirectoryProblems(JSON.parse(readFileSync(resolve(root, 'opencode.json'), 'utf8')))
    for (const problem of problems) console.error(problem)
    process.exit(problems.length ? 2 : 0)
  }
  let call
  try { call = JSON.parse(readFileSync(0, 'utf8')) } catch { process.exit(2) }
  const event = eventForTool(call?.tool, call?.args)
  if (!event) process.exit(0)
  const result = spawnSync(process.execPath, [guard], { input: JSON.stringify(event), encoding: 'utf8' })
  if (result.status === 0) process.exit(0)
  const reason = (result.stderr || result.stdout || result.error?.message || 'the poutine guard failed').trim()
  console.error(reason)
  process.exit(2)
}

if (import.meta.main) main()
