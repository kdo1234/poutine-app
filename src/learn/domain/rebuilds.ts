/**
 * "Rebuild from memory" (PLAN.md §17 item 5): parsing `packs/ai/content/rebuilds/<id>.md` for the
 * pack build, and the card that brings a rebuild back in review. Pure.
 *
 * A rebuild file is `+++` TOML frontmatter (`id`, `phase`, `title`, `pages`, `hints`), the task text,
 * then three fenced blocks: ```python (the blank starter), ```python solution and ```python test.
 */
import { parseSpecToml, splitTomlFrontmatter } from '../../domain/tomlReader.ts'
import type { PackRebuild } from './packTypes.ts'
import { studyIdForSlug } from './studyIds.ts'
import type { LearnCardDraft } from './learnCards.ts'
import type { ReviewGrade } from '../../domain/spacedRepetition'

export type ParsedRebuild = Omit<PackRebuild, 'owner'>

function block(body: string, tag: string): string | null {
  const match = new RegExp('```python' + (tag ? `[ \\t]+${tag}` : '') + '[ \\t]*\\n([\\s\\S]*?)```').exec(body)
  return match?.[1] ?? null
}

/** Throws with a message naming the file on anything malformed; the checker enforces the limits. */
export function parseRebuildMarkdown(raw: string, fileId: string): ParsedRebuild {
  const fail = (why: string) => new Error(`rebuilds/${fileId}.md: ${why}`)
  let split: ReturnType<typeof splitTomlFrontmatter>
  try {
    split = splitTomlFrontmatter(raw)
  } catch (error) {
    throw fail(error instanceof Error ? error.message : String(error))
  }
  if (!split) throw fail('missing +++ frontmatter')
  const fm = parseSpecToml(split.frontmatter)
  const body = split.body
  const starter = block(body, '')
  const solution = block(body, 'solution')
  const test = block(body, 'test')
  if (fm.id !== fileId) throw fail(`id must be "${fileId}"`)
  if (typeof fm.phase !== 'number') throw fail('phase must be a number')
  if (typeof fm.title !== 'string' || !fm.title.trim()) throw fail('missing title')
  if (!Array.isArray(fm.pages) || fm.pages.length === 0 || !fm.pages.every((page) => typeof page === 'string')) throw fail('pages must list page slugs')
  if (!Array.isArray(fm.hints) || !fm.hints.every((hint) => typeof hint === 'string')) throw fail('hints must be strings')
  if (starter === null || solution === null || test === null) throw fail('needs python, python solution and python test blocks')
  return {
    id: fileId,
    phase: fm.phase,
    title: fm.title,
    pages: fm.pages,
    hints: fm.hints,
    prompt: (body.split('```', 1)[0] ?? '').trim(),
    starter,
    solution,
    test,
  }
}

/** `<owner>#rebuild:<id>`: the rebuild's review card. */
export function rebuildLearnRef(rebuild: Pick<PackRebuild, 'owner' | 'id'>): string {
  return `${rebuild.owner}#rebuild:${rebuild.id}`
}

const REBUILD_REF = /^[a-z0-9-]+#rebuild:([a-z0-9-]+)$/

/** The rebuild id in a `learnRef`, or null for any other card. */
export function rebuildIdFromLearnRef(learnRef: string | undefined | null): string | null {
  return learnRef ? REBUILD_REF.exec(learnRef)?.[1] ?? null : null
}

/** The `code` card that brings a rebuild back in review: the task in front, the hints on the back. */
export function rebuildCardDraft(rebuild: PackRebuild): LearnCardDraft {
  return {
    front: `**Rebuild from memory: ${rebuild.title}.** ${rebuild.prompt}`,
    back: rebuild.hints.map((hint) => `- ${hint}`).join('\n'),
    sourceId: studyIdForSlug(rebuild.owner),
    cardType: 'code',
    learnRef: rebuildLearnRef(rebuild),
  }
}

/** A rebuild's grade: on your own is Good; with hints, Hard; after the solution or all hints, Again. */
export function rebuildGrade(hintsUsed: number, sawSolution: boolean, hintCount: number): ReviewGrade {
  if (sawSolution || (hintCount > 0 && hintsUsed >= hintCount)) return 'again'
  return hintsUsed > 0 ? 'hard' : 'good'
}
