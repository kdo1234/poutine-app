import { markdownTextLines } from '../src/domain/markdownLineEndings'
export function writeSettingsCallerSummary(meta: unknown) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return ''
  const record = meta as Record<string, unknown>
  const keys = Array.isArray(record.keys)
    ? record.keys.filter((key): key is string => typeof key === 'string')
    : []
  const stack = typeof record.stack === 'string' ? record.stack : ''
  const stackLines = markdownTextLines(stack)
    .map((line) => line.trim())
    .filter((line) => line && !line.includes('writeAppSettings caller'))
    .slice(0, 8)
  const parts = [
    keys.length > 0 ? `Patch keys: ${keys.join(', ')}` : '',
    stackLines.length > 0 ? `Renderer call stack:\n${stackLines.join('\n')}` : '',
  ].filter(Boolean)
  return parts.length > 0 ? `\n${parts.join('\n')}` : ''
}
