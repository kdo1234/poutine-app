/**
 * The pack contract in code (docs/learn/pack-contract.md): the manifest every built pack carries, the
 * requirements the build derives from what a pack actually uses, and the app's compatibility check.
 * Pure: the build passes source text in, the app passes its capabilities in.
 */
import type { LearnPack, PackManifest, VizSpec } from './packTypes.ts'
import { compareCodePoints } from '../../domain/compareCodePoints.ts'
import { markdownTextLines } from '../../domain/markdownLineEndings.ts'
import { stripHashComment } from '../../domain/trailingTrim.ts'

/** The artifact format this app reads. Changes only when a developer changes the built pack's shape. */
export const PACK_SCHEMA_VERSION = 1
const SUPPORTED_PACK_SCHEMA_VERSIONS: readonly number[] = [1]

/** What this app provides to packs. */
export interface AppPackCapabilities {
  viz: ReadonlySet<string>
  /** `torch.zeros`, `torch.nn.Linear`, `Tensor.view`, `lab.show`, … */
  pythonApi: ReadonlySet<string>
}

/** `{ "torch": [{ name: "zeros", … }, …], "torch.nn": […], … }` (supportedApi.generated.json) → qualified names. */
export function pythonApiNames(supportedApi: Record<string, ReadonlyArray<string | { name: string }>>): Set<string> {
  const names = new Set<string>()
  for (const [scope, list] of Object.entries(supportedApi)) {
    for (const entry of list) names.add(`${scope}.${typeof entry === 'string' ? entry : entry.name}`)
  }
  return names
}

function vizIds(spec: VizSpec | undefined, into: Set<string>): void {
  if (!spec) return
  const id = (spec as { primitive?: string; bespoke?: string }).primitive ?? (spec as { bespoke?: string }).bespoke
  if (id) into.add(id)
}

const SCOPES: ReadonlyArray<[RegExp, string]> = [
  [/\btorch\.nn\.functional\.([A-Za-z]\w*)/g, 'torch.nn.functional'],
  [/\bF\.([A-Za-z]\w*)/g, 'torch.nn.functional'],
  [/\btorch\.nn\.([A-Za-z]\w*)/g, 'torch.nn'],
  [/\bnn\.([A-Za-z]\w*)/g, 'torch.nn'],
  [/\btorch\.([A-Za-z]\w*)/g, 'torch'],
  [/\blab\.([A-Za-z]\w*)/g, 'lab'],
]

/** Python code with comments and docstrings removed, so prose that mentions an API isn't a requirement. */
export function codeOnly(source: string): string {
  return markdownTextLines(source
    .replace(/("""|''')[\s\S]*?\1/g, ''))
    .map((line) => stripHashComment(line))
    .join('\n')
}

/** Every `torch` / `nn` / `F` / `lab` name the code uses, qualified (`torch.nn.Linear`). */
export function pythonApiUsed(sources: readonly string[]): string[] {
  const used = new Set<string>()
  for (const source of sources) {
    const code = codeOnly(source)
    for (const [pattern, scope] of SCOPES) {
      for (const match of code.matchAll(pattern)) {
        // `torch.nn` / `torch.nn.functional` are scopes, not names in `torch`.
        if (scope === 'torch' && (match[1] === 'nn' || match[1] === 'Tensor')) continue
        if (scope === 'torch.nn' && match[1] === 'functional') continue
        used.add(`${scope}.${match[1]}`)
      }
    }
  }
  return [...used].sort(compareCodePoints)
}

/**
 * What a built pack requires from the app: every visual its pages and cards use, and every Python API
 * name its runnable code uses (the teaching modules, exercises and Try it cells; never `## Real code`,
 * which is shown, not run).
 */
export function packRequirements(pack: Pick<LearnPack, 'concepts'>, moduleSources: readonly string[]): PackManifest['requires'] {
  const viz = new Set<string>()
  const runnable: string[] = [...moduleSources]
  for (const concept of pack.concepts) {
    vizIds(concept.viz, viz)
    for (const card of concept.cards) vizIds(card.viz, viz)
    runnable.push(concept.tryIt ?? '')
    for (const exercise of concept.exercises) runnable.push(exercise.starter, exercise.solution, exercise.test)
  }
  return { viz: [...viz].sort(compareCodePoints), pythonApi: pythonApiUsed(runnable) }
}

export interface PackSupport {
  ok: boolean
  /** Human-readable reasons, empty when ok. */
  problems: string[]
}

/** Whether this app can run the pack: a schema it reads, and every requirement provided. */
export function packSupport(manifest: Pick<PackManifest, 'schemaVersion' | 'requires'>, caps: AppPackCapabilities): PackSupport {
  const problems: string[] = []
  if (!SUPPORTED_PACK_SCHEMA_VERSIONS.includes(manifest.schemaVersion)) {
    problems.push(`pack format ${manifest.schemaVersion} (this app reads ${SUPPORTED_PACK_SCHEMA_VERSIONS.join(', ')})`)
  }
  const missingViz = manifest.requires.viz.filter((id) => !caps.viz.has(id))
  if (missingViz.length > 0) problems.push(`visuals: ${missingViz.join(', ')}`)
  const missingApi = manifest.requires.pythonApi.filter((name) => !caps.pythonApi.has(name))
  if (missingApi.length > 0) problems.push(`Python: ${missingApi.join(', ')}`)
  return { ok: problems.length === 0, problems }
}
