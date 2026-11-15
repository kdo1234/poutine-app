import { compareText } from './appLocale'

export function countLabel(count: number, singular: string, plural = `${singular}s`) {
  if (count === 0) return ''
  return countLabelWithZero(count, singular, plural)
}

function joinPhrases(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`
}

/** "3 notes link here". Catalog labels are lowercased; one dependent uses "links". */
export function linksHereLabel(groups: readonly { count: number; singular: string; plural?: string }[]): string {
  const phrases = groups
    .flatMap((group) => {
      const singular = group.singular.trim().toLowerCase()
      if (group.count <= 0 || !singular) return []
      const plural = group.plural?.trim().toLowerCase()
      return [{ count: group.count, singular, text: countLabel(group.count, singular, plural || undefined) }]
    })
    .sort((left, right) => compareText(left.singular, right.singular) || compareText(left.text, right.text))
  if (phrases.length === 0) return ''
  const total = phrases.reduce((sum, phrase) => sum + phrase.count, 0)
  return `${joinPhrases(phrases.map((phrase) => phrase.text))} ${total === 1 ? 'links' : 'link'} here`
}

export function countLabelWithZero(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}
