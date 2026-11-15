#!/usr/bin/env node
// The checker of the multi-user test (docs/gitlab-multi-user-test-plan.md "What is checked after
// every round"). It reads only the vault copies, the GitLab API and git, never the apps' own
// status, and writes one JSON report.
//
//   node scripts/dev/gitlab-multiuser/check.mjs --copies <copies.json> [--report <out.json>]
//
// copies.json maps each vault to its copies on this Mac: { "team": ["/…/ana/team", "/…/ben/team"], … }.
// GitLab's address and the users' tokens come from env.mjs's credentials file.
import { spawnSync } from 'node:child_process'
import { gitBin } from '../../lib/gitBin.mjs'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readCredentials } from './env.mjs'

const kindFolders = ['note', 'task', 'project', 'person', 'team', 'transcript', 'chat']
const markerPattern = /<!-{2} poutine:([A-Za-z0-9_-]+) -{2}>/gu

function git(root, args) {
  const result = spawnSync(gitBin, ['-C', root, ...args], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

/** The object ids a vault copy holds (file names under the kind folders), system objects left out. */
export function objectIds(root) {
  const ids = new Set()
  for (const folder of kindFolders) {
    const dir = join(root, folder)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      if (!/\.(md|toml)$/u.test(name)) continue
      const text = readFileSync(join(dir, name), 'utf8')
      if (/^system\s*=\s*true/mu.test(text)) continue
      ids.add(name.replace(/\.(md|toml)$/u, ''))
    }
  }
  return ids
}

/** Every Poutine task marker in a list of issues, with the issues that carry each. */
export function issueMarkers(issues) {
  const markers = new Map()
  for (const issue of issues) {
    for (const match of String(issue.description ?? '').matchAll(markerPattern)) {
      const iids = markers.get(match[1]) ?? []
      iids.push(issue.iid)
      markers.set(match[1], iids)
    }
  }
  return markers
}

/** The pure checks over what was read, so they can be tested without GitLab. */
export function checkRound({ copies, trees, branches, issues }) {
  const problems = []
  for (const [vault, roots] of Object.entries(copies)) {
    const distinct = new Set(roots.map((root) => trees[root] ?? 'unreadable'))
    if (distinct.size > 1) problems.push({ check: 'copies-match', vault, detail: `the copies' main trees differ: ${roots.map((root) => `${root}=${trees[root] ?? 'unreadable'}`).join(', ')}` })
    const names = (branches[vault] ?? []).map((branch) => branch.name)
    if (names.join(',') !== 'main') problems.push({ check: 'history', vault, detail: `the project's branches are [${names.join(', ')}], not just main` })
    if (!(branches[vault] ?? []).find((branch) => branch.name === 'main')?.protected) problems.push({ check: 'history', vault, detail: 'main is not protected' })
  }
  // Nothing leaks: no object id of one vault is in another vault.
  const idsByVault = Object.fromEntries(Object.entries(copies).map(([vault, roots]) => [vault, new Set(roots.flatMap((root) => [...objectIds(root)]))]))
  const vaultNames = Object.keys(idsByVault)
  for (let a = 0; a < vaultNames.length; a += 1) {
    for (let b = a + 1; b < vaultNames.length; b += 1) {
      const shared = [...idsByVault[vaultNames[a]]].filter((id) => idsByVault[vaultNames[b]].has(id))
      if (shared.length > 0) problems.push({ check: 'nothing-leaks', vault: `${vaultNames[a]}+${vaultNames[b]}`, detail: `objects in both: ${shared.slice(0, 10).join(', ')}` })
    }
  }
  // Tasks and issues match: every marker names a task of that vault, once.
  for (const [vault, list] of Object.entries(issues)) {
    for (const [taskId, iids] of issueMarkers(list)) {
      if (iids.length > 1) problems.push({ check: 'tasks-issues', vault, detail: `task ${taskId} has ${iids.length} issues (#${iids.join(', #')})` })
      if (!idsByVault[vault]?.has(taskId)) {
        const elsewhere = vaultNames.filter((other) => other !== vault && idsByVault[other].has(taskId))
        problems.push({ check: elsewhere.length ? 'nothing-leaks' : 'tasks-issues', vault, detail: elsewhere.length ? `issue for ${taskId} of ${elsewhere.join(', ')} is in ${vault}'s project` : `issue for ${taskId}, which no copy of ${vault} has` })
      }
    }
  }
  return problems
}

async function gitlab(baseUrl, token, path) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { 'PRIVATE-TOKEN': token } })
  if (!response.ok) throw new Error(`GitLab ${path}: HTTP ${response.status}`)
  return response.json()
}

async function main() {
  const option = (name) => { const index = process.argv.indexOf(name); return index >= 0 ? process.argv[index + 1] : undefined }
  const copiesPath = option('--copies')
  if (!copiesPath) throw new Error('usage: node scripts/dev/gitlab-multiuser/check.mjs --copies <copies.json> [--report <out.json>]')
  const copies = JSON.parse(readFileSync(copiesPath, 'utf8'))
  const credentials = readCredentials()
  const anyToken = Object.values(credentials.tokens)[0]
  const trees = {}
  for (const roots of Object.values(copies)) for (const root of roots) trees[root] = git(root, ['rev-parse', 'main^{tree}'])
  const branches = {}
  const issues = {}
  for (const vault of Object.keys(copies)) {
    const project = credentials.projects[vault]
    if (!project) throw new Error(`No GitLab project for ${vault} in the credentials.`)
    // The root-less token of a member of every project: the first user listed for the vault.
    const member = Object.keys(credentials.tokens).find((name) => (credentials.members?.[vault] ?? [name]).includes(name)) ?? Object.keys(credentials.tokens)[0]
    const token = credentials.tokens[member] ?? anyToken
    branches[vault] = await gitlab(credentials.baseUrl, token, `/api/v4/projects/${project.id}/repository/branches?per_page=100`)
    issues[vault] = await gitlab(credentials.baseUrl, token, `/api/v4/projects/${project.id}/issues?scope=all&state=all&per_page=100`)
  }
  const problems = checkRound({ copies, trees, branches, issues })
  const report = { checkedAt: new Date().toISOString(), problems, trees, issueCounts: Object.fromEntries(Object.entries(issues).map(([vault, list]) => [vault, list.length])) }
  const out = option('--report')
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
  console.log(problems.length === 0 ? '[gitlab-multiuser] check: no problems' : `[gitlab-multiuser] check: ${problems.length} problem(s)\n${problems.map((problem) => `  ${problem.check} ${problem.vault}: ${problem.detail}`).join('\n')}`)
  process.exitCode = problems.length === 0 ? 0 : 1
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`[gitlab-multiuser] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
