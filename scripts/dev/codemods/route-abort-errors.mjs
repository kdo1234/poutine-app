// X#12: route abort-error constructors and `name === 'AbortError'` checks through src/domain/errors.ts.
// Usage: node scripts/dev/codemods/route-abort-errors.mjs [--apply]
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'

const apply = process.argv.includes('--apply')
const checkRe = /error instanceof Error && error\.name === 'AbortError'/g
const edits = [
  ['src/learn/listening/macListeningPlayer.ts', [[checkRe, 'isAbortError(error)']], ['isAbortError']],
  ['src/services/semanticSearchService.ts', [[checkRe, 'isAbortError(error)']], ['isAbortError']],
  ['src/services/embeddingModelIdentity.ts', [[checkRe, 'isAbortError(error)']], ['isAbortError']],
  ['src/services/embeddingPipeline.ts', [[checkRe, 'isAbortError(error)']], ['isAbortError']],
  ['src/app/useOnDeviceModels.ts', [["error instanceof DOMException && error.name === 'AbortError'", 'isAbortError(error)']], ['isAbortError']],
  ['src/app/noteShare.ts', [["typeof error === 'object' && error !== null && 'name' in error && (error as { name?: unknown }).name === 'AbortError'", 'isAbortError(error)']], ['isAbortError']],
  ['src/eval/useTaskEval.tsx', [["new DOMException('Aborted', 'AbortError')", "abortError('Aborted')"]], ['abortError']],
  ['src/domain/networkReachability.ts', [["new DOMException('The operation was cancelled while offline.', 'AbortError')", "abortError('The operation was cancelled while offline.')"]], ['abortError']],
  ['src/domain/httpClient.ts', [["new DOMException('The operation was aborted.', 'AbortError')", 'abortError()']], ['abortError']],
  ['src/domain/httpRetry.ts', [["new DOMException('The operation was aborted.', 'AbortError')", 'abortError()']], ['abortError']],
  ['src/services/pairedOllamaRelay.ts', [["new DOMException('The operation was aborted.', 'AbortError')", 'abortError()']], ['abortError']],
  ['electron/fetchOnlySession.ts', [["function abortError(signal: AbortSignal): Error {\n  return signal.reason instanceof Error ? signal.reason : new DOMException('The request was aborted.', 'AbortError')\n}", "function abortReason(signal: AbortSignal): Error {\n  return signal.reason instanceof Error ? signal.reason : abortError('The request was aborted.')\n}"], ['abortError(signal)', 'abortReason(signal)']], ['abortError']],
  ['src/services/providerRelayClient.ts', [["function abortError() {\n  return new DOMException('The operation was aborted.', 'AbortError')\n}\n\n", ''], ['abortError()', 'abortError()']], ['abortError']],
  ['src/services/ollamaModelManager.ts', [["function abortError() {\n  return new DOMException('The download was cancelled.', 'AbortError')\n}\n\n", ''], ['abortError()', "abortError('The download was cancelled.')"]], ['abortError']],
  ['src/services/aiAgent.ts', [["function abortError(): Error {\n  const error = new Error('The sandbox agent run was aborted.')\n  error.name = 'AbortError'\n  return error\n}\n\n", ''], ['    abortError,\n', "    abortError: () => abortError('The sandbox agent run was aborted.'),\n"]], ['abortError']],
  ['src/services/codingAgentClient.ts', [["function abortError(provider: CodingAgentProviderId): Error {\n  const error = new Error(`The ${codingAgentLabel(provider)} request was aborted.`)\n  error.name = 'AbortError'\n  return error\n}\n\n", ''], ['abortError: () => abortError(provider)', 'abortError: () => abortError(`The ${codingAgentLabel(provider)} request was aborted.`)']], ['abortError']],
  ['src/services/readModel/client/types.ts', [["export function readModelAbortError(): DOMException {\n  return new DOMException('Read-model request aborted.', 'AbortError')\n}", "export function readModelAbortError(): Error {\n  return abortError('Read-model request aborted.')\n}"]], ['abortError']],
]
for (const [file, pairs, names] of edits) {
  let s = readFileSync(file, 'utf8')
  for (const [from, to] of pairs) {
    const before = s
    s = typeof from === 'string' ? s.split(from).join(to) : s.replace(from, to)
    if (s === before && from !== to) console.log(`NO MATCH ${file}: ${String(from).slice(0, 50)}`)
  }
  const spec = relative(dirname(file), 'src/domain/errors').replace(/^(?!\.)/, './')
  const target = file.startsWith('electron/') ? '../src/domain/errors' : spec
  const imp = new RegExp(`import \\{([^}]*)\\} from '${target.replace(/[.]/g, '\\.')}(?:\\.ts)?'`)
  const m = s.match(imp)
  if (m) {
    const have = m[1].split(',').map((x) => x.trim()).filter(Boolean)
    const next = [...have, ...names.filter((n) => !have.includes(n))]
    s = s.replace(m[0], m[0].replace(m[1], ` ${next.join(', ')} `))
  } else {
    const last = [...s.matchAll(/^import .* from .*$/gm)].at(-1)
    const at = last ? last.index + last[0].length : 0
    s = `${s.slice(0, at)}\nimport { ${names.join(', ')} } from '${target}'${s.slice(at)}`
  }
  console.log(`${apply ? 'edit' : 'would edit'} ${file}`)
  if (apply) writeFileSync(file, s)
}
