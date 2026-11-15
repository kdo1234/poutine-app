// Shared plumbing for the opt-in usability audits: where results go, and an append-only
// JSONL log per audit so every surface is recorded as soon as it finishes — a surface that
// fails or times out is logged and the run moves on, and a re-run resumes after the
// surfaces already logged (delete <out>/<phase>/<audit>.jsonl to start over).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { repoRoot } from '../electronHarness'

const auditOutRoot = resolve(process.env.POUTINE_UX_AUDIT_OUT ?? join(repoRoot, 'test-results', 'ux-audit'))
export const auditPhase = process.env.POUTINE_UX_AUDIT_PHASE ?? 'run'
export const auditPhaseDir = join(auditOutRoot, auditPhase)
export const auditOnly = process.env.POUTINE_UX_AUDIT_ONLY ? new RegExp(process.env.POUTINE_UX_AUDIT_ONLY, 'u') : null

/** Per-step timeout inside an audit: nothing waits long for an element that never shows. */
export const auditStepTimeoutMs = 5_000

export function auditLog<T extends { surface: string }>(name: string) {
  mkdirSync(auditPhaseDir, { recursive: true })
  const file = join(auditPhaseDir, `${name}.jsonl`)
  const read = (): T[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as T) : [])
  return {
    file,
    read,
    done: (surface: string) => read().some((entry) => entry.surface === surface),
    append: (entries: T[]) => { for (const entry of entries) appendFileSync(file, `${JSON.stringify(entry)}\n`) },
  }
}
