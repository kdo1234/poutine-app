// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ESLint } from 'eslint'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { at } from '../test/at';

// Guards that pass while checking nothing are worse than no guard: a schema parity test once
// compared the TS schemas with themselves, and the jscpd ratchet once measured 0 files in a
// worktree. The rule logic has its own tests (eslint-rules/*.test.mjs); this file checks the
// wiring: the real eslint.config.js, run from this checkout (a worktree lives under .claude/),
// still reports each principle's known-bad snippet in the files the principle covers, and the
// principles section still parses into principles whose named lint rules exist.

const eslint = new ESLint({ cwd: process.cwd() })

async function ruleIdsFor(code: string, filePath: string): Promise<string[]> {
  const result = at(await eslint.lintText(code, { filePath }), 0)
  return result.messages.map((message) => message.ruleId ?? `fatal: ${message.message}`)
}

const liveLintCases: Array<{ principle: string; rule: string; filePath: string; code: string }> = [
  { principle: 'STORE-5', rule: 'poutine/no-utc-date-key', filePath: 'src/app/guardProbe.ts', code: 'export const today = new Date().toISOString().slice(0, 10)\n' },
  { principle: 'STORE-5', rule: 'poutine/no-utc-date-key', filePath: 'electron/guardProbe.ts', code: "export const day = new Date().toISOString().split('T')[0]\n" },
  { principle: 'SEC-2', rule: 'poutine/no-html-sink', filePath: 'src/components/GuardProbe.tsx', code: 'export function show(el: HTMLElement, body: string) {\n  el.innerHTML = body\n}\n' },
  { principle: 'SEC-2', rule: 'poutine/no-html-sink', filePath: 'electron/guardProbe.ts', code: "export function show(el: HTMLElement, body: string) {\n  el.insertAdjacentHTML('beforeend', body)\n}\n" },
  { principle: 'UI-1', rule: 'poutine/no-raw-text-button', filePath: 'src/components/GuardProbe.tsx', code: 'export function Probe() {\n  return <button className="button-base button-text">Go</button>\n}\n' },
  { principle: 'UI-1', rule: 'poutine/no-raw-form-control', filePath: 'src/app/GuardProbe.tsx', code: 'export function Probe() {\n  return <select><option>a</option></select>\n}\n' },
  { principle: 'UI-1', rule: 'poutine/no-raw-form-control', filePath: 'src/learn/components/GuardProbe.tsx', code: 'export function Probe() {\n  return <input type="text" />\n}\n' },
  { principle: 'APP-3', rule: 'no-restricted-syntax', filePath: 'src/components/GuardProbe.tsx', code: "export const mac = (deviceClass: string) => deviceClass === 'mac'\n" },
  { principle: 'APP-3', rule: 'no-restricted-syntax', filePath: 'src/app/guardProbe.ts', code: 'export const native = (cap: { isNativePlatform(): boolean }) => cap.isNativePlatform()\n' },
  { principle: 'APP-3', rule: 'no-restricted-syntax', filePath: 'src/components/GuardProbe.tsx', code: "export const iphone = () => navigator.userAgent.includes('iPhone')\n" },
  { principle: 'APP-3', rule: 'no-restricted-syntax', filePath: 'src/app/guardProbe.ts', code: "export const darwin = () => process.platform === 'darwin'\n" },
]

/** The tracked TypeScript files the typed lint lints that none of its `parserOptions.project` holds. */
async function typedLintFilesOutsideProjects(): Promise<string[]> {
  const typedLint = new ESLint({ cwd: process.cwd(), overrideConfigFile: 'eslint.typechecked.config.js' })
  const config = await typedLint.calculateConfigForFile('src/app/guardProbe.ts') as { languageOptions?: { parserOptions?: { project?: unknown } } }
  const project = config.languageOptions?.parserOptions?.project
  const projects = Array.isArray(project) ? project.filter((path): path is string => typeof path === 'string') : []
  expect(projects.length).toBeGreaterThan(0)
  const held = new Set<string>()
  for (const project of projects) {
    const parsed = ts.getParsedCommandLineOfConfigFile(resolve(project), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })
    for (const file of parsed?.fileNames ?? []) held.add(resolve(file))
  }
  const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git'
  const tracked = execFileSync(gitBin, ['ls-files', '*.ts', '*.tsx'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const outside: string[] = []
  for (const file of tracked) {
    if (!held.has(resolve(file)) && !(await typedLint.isPathIgnored(file))) outside.push(file)
  }
  return outside
}

describe('guards are live', () => {
  it('the typed lint has a project for every TypeScript file it lints (scripts/*.test.ts included)', async () => {
    expect(await typedLintFilesOutsideProjects()).toEqual([])
  }, 60_000)

  it('lints this checkout: src/ and electron/ files are not ignored, even inside .claude/worktrees', async () => {
    for (const filePath of ['src/app/guardProbe.ts', 'src/components/GuardProbe.tsx', 'electron/guardProbe.ts']) {
      expect(await eslint.isPathIgnored(filePath), filePath).toBe(false)
    }
  })

  for (const { principle, rule, filePath, code } of liveLintCases) {
    it(`${principle}: eslint.config.js reports ${rule} in ${filePath}`, async () => {
      expect(await ruleIdsFor(code, filePath)).toContain(rule)
    }, 30_000)
  }

  // Parsed here independently of scripts/check-principles.mjs, so a parser that silently
  // finds no principles (and so no problems) shows up.
  function principleEntries(): string[][] {
    const doc = readFileSync('docs/technical-guide.md', 'utf8')
    const start = doc.indexOf('\n## Architecture Principles\n')
    expect(start).toBeGreaterThan(-1)
    const body = doc.slice(start + 1)
    const section = body.slice(0, body.slice(3).search(/^## /mu) + 3)
    return section.split(/\n(?=- \*\*)/u).slice(1).map((entry) => entry.split('\n').map((line) => line.trim()))
  }

  it('the principles section holds 20+ principles, each with an ID and an Enforced by line', () => {
    const entries = principleEntries()
    expect(entries.length).toBeGreaterThanOrEqual(20)
    for (const entry of entries) {
      expect(entry[0], entry[0]).toMatch(/^- \*\*[A-Z]+-\d+\s/u)
      expect(entry.some((line) => line.replace(/^- /u, '').startsWith('Enforced by:')), entry[0]).toBe(true)
    }
  })

  it('every poutine/* lint rule the principles name is a rule eslint.config.js loads', async () => {
    const named = [...new Set(principleEntries().flat().join('\n').match(/`poutine\/[a-z-]+`/gu) ?? [])].map((name) => name.slice(1, -1))
    expect(named.length).toBeGreaterThan(0)
    const config = await eslint.calculateConfigForFile('src/components/GuardProbe.tsx') as { rules: Record<string, unknown> }
    expect(named.filter((rule) => !(rule in config.rules))).toEqual([])
  })
})
