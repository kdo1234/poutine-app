import { decodeJsonRecord } from '../jsonDecode'
import type { ModelErrorCode } from './errorCodes'
import { plainErrorCause } from './errorCore'
import { fillErrorText } from './errorTextFill'

/** Model-provider sentences. Provider call sites import this table, not a shared barrel. */
export const modelErrorText = {
  'model.not-installed': 'The model "{model}" isn\'t installed in {provider}.',
  'model.incomplete': '{provider} stopped before the reply finished.',
  'model.stream-error': '{provider} stopped with an error: {cause}',
  'model.refused-key': 'The provider refused the API key.',
  'model.missing': "The provider doesn't have that model or address.",
  'model.not-found': '{provider} has no model "{model}". Choose another model.',
  'model.rate-limited': 'The provider is limiting requests. Try again in a moment.',
  'model.server': 'The provider had a server error ({status}).',
  'model.status': 'The provider answered {status}{statusText}.',
} as const satisfies Record<ModelErrorCode, string>

export function modelNotInstalledText(model: string, provider: string): string {
  return fillErrorText(modelErrorText['model.not-installed'], { model, provider })
}

export function modelNotFoundText(model: string, provider: string): string {
  return fillErrorText(modelErrorText['model.not-found'], { model, provider })
}

export function modelIncompleteText(provider: string): string {
  return fillErrorText(modelErrorText['model.incomplete'], { provider })
}

export function modelStreamErrorText(provider: string, cause: string): string {
  return fillErrorText(modelErrorText['model.stream-error'], { provider, cause })
}

/** The message inside a provider JSON error body, or '' when the body is not that shape. */
function providerErrorBodyMessage(body: string): string {
  if (!body.trim()) return ''
  const decoded = decodeJsonRecord(body)
  if (!decoded.ok) return ''
  const error = decoded.value.error
  if (typeof error === 'string') return error.trim()
  if (error && typeof error === 'object' && !Array.isArray(error)) {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string' && message.trim()) return message.trim()
  }
  for (const key of ['message', 'detail'] as const) {
    const value = decoded.value[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * Whether a provider's error body says the model id does not exist (R14): OpenAI-compatible APIs answer
 * `error.code` "model_not_found", Anthropic answers a `not_found_error` whose message names the model.
 */
export function isModelNotFoundBody(body: string): boolean {
  if (!body.trim()) return false
  const decoded = decodeJsonRecord(body)
  if (!decoded.ok) return false
  const error = decoded.value.error
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false
  const { code, type, message } = error as Record<string, unknown>
  if (code === 'model_not_found') return true
  return type === 'not_found_error' && typeof message === 'string' && /^model:/u.test(message.trim())
}

function providerStatusCause(status: number, statusText: string): string {
  if (status === 401 || status === 403) return modelErrorText['model.refused-key']
  if (status === 404) return modelErrorText['model.missing']
  if (status === 429) return modelErrorText['model.rate-limited']
  if (status >= 500) return fillErrorText(modelErrorText['model.server'], { status: String(status) })
  const suffix = statusText.trim() ? ` ${statusText.trim()}` : ''
  return fillErrorText(modelErrorText['model.status'], { status: String(status), statusText: suffix })
}

/**
 * The plain cause of a model provider's non-OK response (J2, AI2): the message inside its JSON
 * error body, else a short plain-text body, else a line for the HTTP status. A JSON, HTML or
 * very long body never reaches the screen as it is.
 */
/**
 * An error text that may be a provider's JSON error body passed through as text (a coding agent's
 * result, e.g. Codex's `{"type":"error","status":400,"error":{"message":…}}`): its message, through the
 * same body reader as an HTTP response, else the text as it is.
 */
export function providerErrorText(text: string): string {
  const message = providerErrorBodyMessage(text)
  return message ? plainErrorCause(message) : text
}

export function providerErrorCause(body: string, status: number, statusText = ''): string {
  const message = providerErrorBodyMessage(body)
  if (message) return plainErrorCause(message)
  const text = body.trim()
  if (text && !/^[[{<]/u.test(text) && text.length <= 300) return plainErrorCause(text)
  return providerStatusCause(status, statusText)
}
