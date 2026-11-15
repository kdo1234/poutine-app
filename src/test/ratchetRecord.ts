import { readFileSync } from 'node:fs'
import ratchets from '../../config/principle-ratchets.json' with { type: 'json' }
import ratchetPolicy from '../../config/ratchet-policy.json' with { type: 'json' }
import { writeFileAtomicSync } from '../../electron/atomicWrite'
import { escapeRegExp } from '../domain/regExpEscape'
import { at } from './at';

// Live pin updates for `npm run ratchets:measure`. A planted check uses ratchetProblem, which
// never writes: a size value or a strict fall in a fixture must not re-pin the repo.

export type RatchetName = Exclude<keyof typeof ratchets, '$comment'>

export function cap(name: RatchetName): number {
  return at((ratchets as unknown as Record<string, number>), name)
}

/** The size class (config/ratchet-policy.json `size`): a rise only warns; every other ratchet is strict. */
const sizeRatchets: ReadonlySet<string> = new Set(ratchetPolicy.size)

export interface RatchetOutcome {
  problem: string | null
  warning: string | null
  note: string | null
}

/** A ratchet with no pin fails, strict or size, and names the measured value and the line that pins it. */
export function unpinnedProblem(id: string, name: string, measured: number): string {
  return `${id} ratchet \`${name}\` has no pin (measured ${measured}). Add \`"${name}": ${measured},\` to config/principle-ratchets.json and the line "Ratchet \`${name}\`: ${measured}" to docs/technical-guide.md (a size ratchet also goes in config/ratchet-policy.json size).`
}

/**
 * A strict ratchet fails on a rise; a size ratchet warns. A fall never fails: it is a note, and
 * `npm run ratchets:measure` re-pins. `slack` is the allowed drift below the cap before a note.
 */
export function ratchetOutcome(id: string, name: string, limit: number | undefined, measured: number, size: ReadonlySet<string> = sizeRatchets, slack = 0): RatchetOutcome {
  if (typeof limit !== 'number') return { problem: unpinnedProblem(id, name, measured), warning: null, note: null }
  if (measured > limit) {
    if (size.has(name)) return { problem: null, warning: `${id} size ratchet \`${name}\` rose to ${measured} (pin ${limit}): warning only (config/ratchet-policy.json size); npm run ratchets:measure re-pins it`, note: null }
    return { problem: `${id} strict ratchet \`${name}\` rose to ${measured} (cap ${limit}). Fix the code: a strict pin never rises (scripts/lib/ratchetPins.mjs).`, warning: null, note: null }
  }
  if (measured < limit - slack) {
    return { problem: null, warning: null, note: `${name} fell to ${measured} (pin ${limit}); npm run ratchets:measure lowers it` }
  }
  return { problem: null, warning: null, note: null }
}

/** Fails above the cap (strict ratchets only). Never writes a pin, so a planted value cannot re-pin. */
export function ratchetProblem(id: string, name: RatchetName, measured: number, slack = 0): string | null {
  const outcome = ratchetOutcome(id, name, cap(name), measured, sizeRatchets, slack)
  if (outcome.warning) console.warn(`WARNING ${outcome.warning}`)
  if (outcome.note) console.info(`NOTE ${outcome.note}`)
  return outcome.problem
}

/**
 * `npm run ratchets:measure` (UPDATE_RATCHETS=1): writes the measured value in
 * config/principle-ratchets.json and in its `Ratchet \`name\`: N` line in docs/technical-guide.md.
 * A strict pin only goes down; a size pin (`allowRise`) follows the measurement up or down.
 */
export function setRatchet(name: string, measured: number, allowRise = false, configPath = 'config/principle-ratchets.json', docPath = 'docs/technical-guide.md') {
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
  const previous = config[name]
  if (typeof previous !== 'number' || measured === previous || (!allowRise && measured > previous)) return
  const doc = readFileSync(docPath, 'utf8')
  const escaped = escapeRegExp
  const line = new RegExp(`(Ratchet \`${escaped(name)}\`: )${escaped(String(previous))}(?![\\d]|\\.\\d)`, 'u')
  if (!line.test(doc)) throw new Error(`docs: no "Ratchet \`${name}\`: ${previous}" line to lower`)
  config[name] = measured
  writeFileAtomicSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
  writeFileAtomicSync(docPath, doc.replace(line, `$1${measured}`))
}

/**
 * The live measurement. Measure mode re-pins from this call only. Pass `paths` in a test so a
 * fixture never writes the repo pins (an omitted path uses the real files).
 */
export function recordRatchet(id: string, name: RatchetName, measured: number, slack = 0, paths?: { configPath: string; docPath: string }): string | null {
  if (process.env.UPDATE_RATCHETS === '1' && measured !== cap(name) && (sizeRatchets.has(name) || measured < cap(name))) {
    if (paths) setRatchet(name, measured, sizeRatchets.has(name), paths.configPath, paths.docPath)
    else setRatchet(name, measured, sizeRatchets.has(name))
    return null
  }
  return ratchetProblem(id, name, measured, slack)
}
