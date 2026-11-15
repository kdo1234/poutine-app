import type { CalendarItemKind } from './types'

export function calendarReadModelRowsById<Row extends { id: string }>(
  calendarRows: ReadonlyArray<{ kind: CalendarItemKind; id: string }>,
  kind: CalendarItemKind,
  queryRows: (id: string) => readonly Row[],
) {
  const ids = Array.from(new Set(calendarRows.filter((row) => row.kind === kind).map((row) => row.id)))
  const byId = new Map<string, Row>()
  for (const id of ids) {
    const row = queryRows(id).find((candidate) => candidate.id === id)
    if (row) byId.set(id, row)
  }
  return byId
}
