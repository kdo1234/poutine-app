import { describe, expect, it } from 'vitest'
import { plainErrorCause, userFacingError } from './errorCore'
import { incompleteInstallCopy } from './ipc'
import { providerErrorCause } from './model'
import { addressUnreachableMessage, isServerUnreachableMessage, serverUnreachableMessage } from './http'

describe('userFacingError (CW4: one owner of error copy shown to people)', () => {
  it.each([
    [new Error("Error invoking remote method 'vault:readFile': Error: ENOENT: no such file or directory, open '/v/a.md'"), "The file or folder isn't there."],
    [new Error('EACCES: permission denied, open /v/a.md'), "Poutine doesn't have permission to use the file or folder."],
    [new Error('ENOSPC: no space left on device'), 'The disk is full.'],
    [new Error('The sandbox helper is missing. Rebuild it with npm run sandbox:helper:build.'), incompleteInstallCopy],
    [new Error('Build the PoutineLanSyncHelper target.'), incompleteInstallCopy],
    [new Error('connect ECONNREFUSED 127.0.0.1:11434'), "Poutine couldn't reach it."],
    [new Error('net::ERR_INTERNET_DISCONNECTED'), "Poutine couldn't reach it."],
    [new Error('task_x: `urgent` must be true/false, found "true"'), 'task_x: `urgent` must be true/false, found "true".'],
    ['', 'Something went wrong.'],
    [undefined, 'Something went wrong.'],
  ])('%s reads as %s', (error, cause) => {
    expect(plainErrorCause(error)).toBe(cause)
  })

  it('says what could not be done, then the plain cause, and never the raw IPC or errno text', () => {
    const message = userFacingError(new Error("Error invoking remote method 'app:backupVault': Error: EIO: i/o error, write"), { action: 'back up the vault' })
    expect(message).toBe("Couldn't back up the vault. The disk reported an error.")
    expect(message).not.toMatch(/invoking|EIO|remote method/u)
  })
})

describe('providerErrorCause (J2, AI2: a provider error body never reaches the screen raw)', () => {
  it.each([
    ['{"error":"model \\"x\\" not found, try pulling it first"}', 404, 'model "x" not found, try pulling it first.'],
    ['{"error":{"message":"Invalid model name","type":"invalid_request_error"}}', 400, 'Invalid model name.'],
    ['{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 529, 'Overloaded.'],
    ['{"detail":"Not authenticated"}', 401, 'Not authenticated.'],
    ['{"unexpected":true}', 401, 'The provider refused the API key.'],
    ['<html><body>Bad Gateway</body></html>', 502, 'The provider had a server error (502).'],
    ['', 429, 'The provider is limiting requests. Try again in a moment.'],
    ['', 404, "The provider doesn't have that model or address."],
    ['busy', 503, 'busy.'],
  ])('%s (%i) reads %s', (body, status, expected) => {
    expect(providerErrorCause(body, status)).toBe(expected)
  })

  it('never shows a long body as it is', () => {
    expect(providerErrorCause('x'.repeat(301), 418, "I'm a teapot")).toBe("The provider answered 418 I'm a teapot.")
  })
})

describe('connection failure text (V9: one owner words "Unable to connect")', () => {
  it('names the server and cause, says offline instead when the device is, and recognises both', () => {
    const failed = serverUnreachableMessage({ server: 'Ollama', url: 'http://localhost:11434', cause: 'fetch failed', offline: false })
    expect(failed).toBe('Unable to connect to Ollama at http://localhost:11434: fetch failed')
    const offline = serverUnreachableMessage({ server: 'OpenAI', url: 'https://api.openai.com/v1', cause: 'fetch failed', offline: true })
    expect(offline).toBe("You're offline, so Poutine couldn't reach OpenAI.")
    expect(isServerUnreachableMessage(`Ollama is busy. ${failed}`, 'Ollama')).toBe(false)
    expect(isServerUnreachableMessage(failed, 'Ollama')).toBe(true)
    expect(isServerUnreachableMessage(offline, 'OpenAI')).toBe(true)
    expect(addressUnreachableMessage('http://mac.local:11434')).toBe('Unable to connect to http://mac.local:11434.')
  })
})
