export function isNaturalTaskCreationRequest(input: string) {
  const text = input.trim().toLowerCase()
  if (!text || text.startsWith('/')) return false
  if (/\b(how|what|why|where|when)\s+(do|can|should)\s+i\b/.test(text)) return false
  if (/\b(don't|dont|do not|without)\s+(make|create|add|draft|open|set up|log|capture)\b.{0,40}\b(task|todo|to-do|action item|follow-up|followup)\b/.test(text)) return false

  const createVerb = /\b(make|create|add|draft|open|set up|log|capture|put)\b/
  const taskNoun = /\b(task|todo|to-do|action item|follow-up|followup)\b/
  if (createVerb.test(text) && taskNoun.test(text)) return true

  return /\b(remind|reminder)\b.{0,80}\b(to|for)\b/.test(text)
}

export function naturalTaskCreationSummary(titles: string[]) {
  if (titles.length === 0) return 'I could not find a concrete task in that request.'
  if (titles.length === 1) return `Created task draft "${titles[0]}" via the official task extractor. It will autosave from the editor.`
  return [
    `Created ${titles.length} task drafts via the official task extractor:`,
    ...titles.map((title) => `- ${title}`),
  ].join('\n')
}
