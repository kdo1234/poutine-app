import type { TaskEvalAtom, TaskEvalScenarioContext, TaskExtractionEvalPair } from '../app/types'
import { normalizeDueDatePhrase } from './datePolicy'
import { formatTaskSuggestion, formatTaskSuggestions, parseEvalGeneratedOutput } from './taskSuggestionParsing'

function dateFromKey(value: string) {
  return new Date(`${value}T12:00:00`)
}

function addDays(value: string, days: number) {
  const date = dateFromKey(value)
  date.setDate(date.getDate() + days)
  return date
}

function ordinal(day: number) {
  const mod100 = day % 100
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`
  const suffix = day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th'
  return `${day}${suffix}`
}

const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function randomText(items: string[], random: () => number) {
  return items[Math.floor(random() * items.length)] ?? ''
}

function renderDueDateTemplate(template: string, currentDate: string, days: number) {
  const date = addDays(currentDate, days)
  const day = date.getDate()
  return template
    .replaceAll('{{days}}', String(days))
    .replaceAll('{{day}}', String(day))
    .replaceAll('{{ordinalDay}}', ordinal(day))
    .replaceAll('{{monthName}}', monthNames[date.getMonth()] ?? '')
}

function dynamicDueDatePhrases(currentDate: string, templates: string[]) {
  const anchor = dateFromKey(currentDate)
  if (Number.isNaN(anchor.getTime())) return []
  const phrases: string[] = []
  for (let days = 2; days <= 10; days += 1) {
    phrases.push(...templates.map((template) => renderDueDateTemplate(template, currentDate, days)))
  }
  return phrases
}

export function generatedAtomDueDatePlan(currentDate: string, phraseOptions: string[], dynamicPhraseTemplates: string[], random: () => number) {
  if (random() < 0.35) return undefined
  const candidates = dueDatePhraseCandidates(currentDate, phraseOptions, dynamicPhraseTemplates)
  if (candidates.length === 0) return undefined
  return candidates[Math.floor(random() * candidates.length)]
}

export function generatedAtomScenario(scenarios: string[], domains: string[], categories: string[], random: () => number): TaskEvalScenarioContext {
  return {
    scenario: randomText(scenarios, random),
    domain: randomText(domains, random),
    category: randomText(categories, random),
  }
}

export function dueDatePhraseCandidates(currentDate: string, phraseOptions: string[], dynamicPhraseTemplates: string[]) {
  return [
    ...phraseOptions,
    ...dynamicDueDatePhrases(currentDate, dynamicPhraseTemplates),
  ].map((phrase) => {
    const normalized = normalizeDueDatePhrase(phrase, currentDate)
    return normalized.dueDate ? { phrase, dueDate: normalized.dueDate } : null
  }).filter((candidate): candidate is { phrase: string; dueDate: string } => Boolean(candidate))
    .filter((candidate, index, candidates) => candidates.findIndex((item) => item.phrase === candidate.phrase) === index)
}

export function inputContainsDueDatePhrase(input: string, phrase: string) {
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
  return normalize(input).includes(normalize(phrase))
}

export function isValidGeneratedAtom(output: string, dueDate: string | undefined) {
  const tasks = parseEvalGeneratedOutput(output)
  const [task] = tasks
  if (tasks.length !== 1 || !task) return false
  if (dueDate) return task.dueDate === dueDate
  return !task.dueDate
}

export function canonicalAtomOutput(output: string) {
  const tasks = parseEvalGeneratedOutput(output)
  const [task] = tasks
  if (tasks.length !== 1 || !task) return output.trim()
  return formatTaskSuggestion({
    title: task.title,
    assignees: task.assignees,
    ...(task.dueDate ? { dueDate: task.dueDate } : {}),
    urgent: task.urgent,
  })
}

function atomOutputFingerprint(output: string) {
  return canonicalAtomOutput(output).replace(/\s+/g, ' ').trim().toLowerCase()
}

export function duplicateAtomForOutput(atoms: TaskEvalAtom[], output: string, currentId?: number) {
  const fingerprint = atomOutputFingerprint(output)
  if (!fingerprint) return undefined
  return atoms.find((atom) => atom.id !== currentId && atom.status === 'complete' && atomOutputFingerprint(atom.output) === fingerprint)
}

function sampleAtoms(atoms: TaskEvalAtom[], count: number, random: () => number) {
  const pool = [...atoms]
  const selected: TaskEvalAtom[] = []
  while (selected.length < count && pool.length > 0) {
    const index = Math.floor(random() * pool.length)
    const [atom] = pool.splice(index, 1)
    if (atom) selected.push(atom)
  }
  return selected
}

export function selectAtomsForTestCase(atoms: TaskEvalAtom[], random: () => number, maxCount = 3, allowEmpty = true) {
  const availableCount = Math.min(maxCount, atoms.length)
  if (availableCount <= 0) return []
  const roll = random()
  const count = allowEmpty && roll < 0.1
    ? 0
    : Math.min(availableCount, roll < 0.55 ? 1 : roll < 0.85 ? 2 : 3)
  return sampleAtoms(atoms, count, random)
}

export function selectUnusedAtomsForTestCase(atoms: TaskEvalAtom[], usedAtomIds: Set<number>, random: () => number, maxCount = 3, allowEmpty = true) {
  const unusedAtoms = atoms.filter((atom) => !usedAtomIds.has(atom.id))
  const selectionPool = unusedAtoms.length > 0 ? unusedAtoms : atoms
  const selectedAtoms = selectAtomsForTestCase(selectionPool, random, maxCount, allowEmpty)
  selectedAtoms.forEach((atom) => usedAtomIds.add(atom.id))
  return selectedAtoms
}

export function fillerLooksContaminated(text: string) {
  return /\b(?:should|needs?\s+to|assigned|owner|due|deadline|deliver|finish|decide|review|follow\s+up|action\s+item|task)\b/i.test(text)
}

export function composeTaskEvalTestCase(id: number, atoms: TaskEvalAtom[], fillerSegments: string[]): TaskExtractionEvalPair {
  const expectedTasks = atoms.flatMap((atom) => parseEvalGeneratedOutput(atom.output))
  const inputParts: string[] = []
  atoms.forEach((atom, index) => {
    if (fillerSegments[index]) inputParts.push(fillerSegments[index])
    inputParts.push(atom.input)
  })
  const tail = fillerSegments[atoms.length]
  if (tail) inputParts.push(tail)
  return {
    id,
    atomIds: atoms.map((atom) => atom.id),
    selectedAtomCount: atoms.length,
    fillerSegments,
    output: expectedTasks.length > 0 ? formatTaskSuggestions(expectedTasks) : '[]',
    input: inputParts.map((part) => part.trim()).filter(Boolean).join('\n\n'),
  }
}
