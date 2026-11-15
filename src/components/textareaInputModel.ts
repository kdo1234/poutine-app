function lineCount(value: string) {
  if (!value.trim()) return 1
  return value.split(/\r\n|\r|\n/).length
}

function collapsedRows(value: string) {
  const count = lineCount(value)
  return count >= 4 ? 4 : count
}

export function textareaRows(value: string, expanded = false) {
  const count = lineCount(value)
  return expanded ? Math.min(count, 40) : collapsedRows(value)
}

export function textareaCanExpand(value: string) {
  return lineCount(value) > collapsedRows(value)
}
