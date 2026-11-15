import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'
import type { KindsWith, LooseHooks } from './kindHooks/kindHooks'
import { uiHooks } from './kindHooks/uiHooks.generated'
import type { NaturalLanguageObjectSearchQuery, NaturalLanguagePersonResolver, NaturalSearchSpec } from './naturalSearchRowHelpers'

// Parses natural-language search phrases ("tasks for Riley due this week").
// The rows themselves come from the read model (readModelGlobalSearchRows.ts).

type SearchableKind = KindsWith<'naturalSearch'>

const searchSpecs: ReadonlyArray<{ kind: SearchableKind; spec: NaturalSearchSpec }> = objectKinds
  .flatMap((kind: ObjectKind) => {
    const hook = (uiHooks as LooseHooks)[kind]?.naturalSearch as (() => NaturalSearchSpec) | undefined
    return hook ? [{ kind: kind as SearchableKind, spec: hook() }] : []
  })
  .sort((a, b) => a.spec.priority - b.spec.priority)

/** A searchable kind's natural-search spec (KIND-2). */
export function naturalSearchSpecFor(kind: string): NaturalSearchSpec | undefined {
  return searchSpecs.find((entry) => entry.kind === kind)?.spec
}

export function parseNaturalLanguageObjectSearch(
  query: string,
  resolvePerson: NaturalLanguagePersonResolver,
  currentUserId = '',
): NaturalLanguageObjectSearchQuery {
  const original = query.trim()
  if (!original) return { recognized: false, text: '' }

  let remainder = original
  const kind = detectKind(original)
  if (kind) {
    remainder = remainder.replace(kindPatternFor(kind), ' ')
  }

  const parsed: NaturalLanguageObjectSearchQuery = {
    recognized: Boolean(kind),
    kind,
    text: '',
  }

  if (kind) remainder = naturalSearchSpecFor(kind)?.phrases(remainder, parsed, { resolvePerson, currentUserId }) ?? remainder

  const text = cleanupSearchText(remainder)
  parsed.text = text
  if (!parsed.recognized && text !== cleanupSearchText(original)) parsed.recognized = true
  return parsed
}

function detectKind(query: string): SearchableKind | undefined {
  return searchSpecs.find(({ spec }) => spec.pattern.test(query))?.kind
}

function kindPatternFor(kind: SearchableKind) {
  return naturalSearchSpecFor(kind)?.pattern ?? /\b\B/
}

function cleanupSearchText(value: string) {
  return value
    .replace(/\b(with|that|are|is|a|an|the)\b/ig, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
