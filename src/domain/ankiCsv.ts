/** Anki's CSV exchange: front, back, and tags. No .apkg (K10). */

export type AnkiCsvCard = {
  front: string
  back: string
  tags: string
}

function csvCell(value: string): string {
  if (/[",\n\r]/u.test(value)) return `"${value.replaceAll('"', '""')}"`
  return value
}

/** RFC 4180 rows. Quotes escape commas, quotes, and line breaks; a quoted quote is doubled. */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/u, '')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === ',') {
      row.push(cell)
      cell = ''
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      continue
    }
    cell += char
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export function ankiCardsToCsv(cards: readonly AnkiCsvCard[]): string {
  const lines = ['front,back,tags', ...cards.map((card) => [card.front, card.back, card.tags].map(csvCell).join(','))]
  return `${lines.join('\n')}\n`
}

/** A card must have a front: the rows that have one, and how many rows have only a back (CFG-REQ). */
export function ankiCardsWithFront(cards: readonly AnkiCsvCard[]): { cards: AnkiCsvCard[]; skipped: number } {
  const kept = cards.filter((card) => card.front.trim())
  return { cards: kept, skipped: cards.length - kept.length }
}

/** Header `front,back,tags` when present; otherwise the first three columns, in that order. */
export function parseAnkiCsv(text: string): AnkiCsvCard[] {
  const rows = parseCsvRows(text).filter((row) => row.some((cell) => cell.trim()))
  if (rows.length === 0) return []
  const [firstRow = []] = rows
  const header = firstRow.map((cell) => cell.trim().toLowerCase())
  const named = header.includes('front') && header.includes('back')
  const body = named ? rows.slice(1) : rows
  const column = (name: string, fallback: number) => {
    if (!named) return fallback
    const at = header.indexOf(name)
    return at >= 0 ? at : fallback
  }
  const frontAt = column('front', 0)
  const backAt = column('back', 1)
  const tagsAt = column('tags', 2)
  return body
    .map((row) => ({ front: row[frontAt] ?? '', back: row[backAt] ?? '', tags: row[tagsAt] ?? '' }))
    .filter((card) => card.front.trim() || card.back.trim())
}
