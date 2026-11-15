import { describe, expect, it } from 'vitest'
import { redactError, redactLogDetails, redactString, redactedPathToken } from './logRedaction'

const home = ['', 'Users', 'sample'].join('/')
const vaultNote = 'people/Example Person — clinic visit.toml'
const absoluteNote = `${home}/Vault/${vaultNote}`

describe('logRedaction (PV1 allow-list)', () => {
  // Each row is a value the old deny-list let through unchanged (PV1, OB5, V2).
  it.each([
    ['an unknown key', { query: 'clinic results' }, { query: '[redacted:string,14]' }],
    ['a message key', { message: 'Example Person has a diagnosis' }, { message: '[redacted:string,30]' }],
    ['a summary key', { summary: 'private' }, { summary: '[redacted:string,7]' }],
    ['a name key', { name: 'Example Person' }, { name: '[redacted:string,14]' }],
    ['an editor excerpt', { excerpt: '# Private heading' }, { excerpt: '[redacted:string,17]' }],
    ['a vault-relative path', { path: vaultNote }, { path: redactedPathToken(vaultNote) }],
    ['an absolute path', { filePath: absoluteNote }, { filePath: redactedPathToken(absoluteNote) }],
    ['a source URL', { sourceUrl: `file://${home}/x.html` }, { sourceUrl: redactedPathToken(`file://${home}/x.html`) }],
    ['a safe key holding free text', { status: 'Example Person is ill' }, { status: '[redacted:string,21]' }],
    ['a secret key', { apiKey: 'sk-abc123' }, { apiKey: '[redacted:secret]' }],
  ])('redacts %s', (_label, details, expected) => {
    expect(redactLogDetails(details)).toEqual(expected)
  })

  it('keeps safe keys, numbers and booleans, and walks nested objects and arrays', () => {
    expect(redactLogDetails({
      event: 'save',
      objectId: 'note_12345678',
      durationMs: 12,
      inputTokens: 40,
      ok: true,
      userAgent: 'Mozilla/5.0 (Macintosh)',
      nested: { prompt: 'private prompt', count: 2, changes: [{ path: 'note/a.md', status: 'modified' }] },
    })).toEqual({
      event: 'save',
      objectId: 'note_12345678',
      durationMs: 12,
      inputTokens: 40,
      ok: true,
      userAgent: 'Mozilla/5.0 (Macintosh)',
      nested: { prompt: '[redacted:string,14]', count: 2, changes: [{ path: redactedPathToken('note/a.md'), status: 'modified' }] },
    })
  })

  it('reduces a path to an extension and a stable hash', () => {
    expect(redactedPathToken(vaultNote)).toMatch(/^\[path:[0-9a-f]{8}\.toml\]$/u)
    expect(redactedPathToken(vaultNote)).toBe(redactedPathToken(vaultNote))
    expect(redactedPathToken('people/other.toml')).not.toBe(redactedPathToken(vaultNote))
    expect(redactedPathToken(`${home}/Vault/`)).toMatch(/^\[path:[0-9a-f]{8}\]$/u)
  })

  it.each([
    ['an email', 'user@example.com', '[email]'],
    ['a URL', 'https://example.com/a?token=abc', '[url]'],
    ['a bearer token', 'Bearer abc123', 'Bearer [secret]'],
    ['a short provider key', 'sk-abc123', '[secret]'],
    ['an AWS key id', 'AKIAIOSFODNN7EXAMPLE', '[secret]'],
    // Built from parts, so no tracked file holds the whole key-shaped literal (secret scanners).
    ['a long opaque value', 'xyz123456789'.repeat(3), '[secret]'],
    ['a home path', '~/Vault/people/x.toml', redactedPathToken('~/Vault/people/x.toml')],
    ['a file URL', `file://${home}/a.txt`, redactedPathToken(`${home}/a.txt`)],
    ['an absolute path', `${home}/Vault`, redactedPathToken(`${home}/Vault`)],
    ['a relative path', 'people/x.toml', redactedPathToken('people/x.toml')],
    ['a phone number', '555-867-5309', '[phone]'],
    ['an international phone number', '+44 20 7946 0958', '[phone]'],
  ])('scrubs %s from a kept string', (_label, input, expected) => {
    expect(redactString(input)).toBe(expected)
  })

  it('leaves dates, versions, ids and MIME types alone', () => {
    expect(redactString('2026-10-24T13:45:12.123Z 1.2.3 note_12345678 image/png')).toBe('2026-10-24T13:45:12.123Z 1.2.3 note_12345678 image/png')
    // A hex hash or commit id is no secret: sync and conflict logs keep their identifiers.
    expect(redactString('head 0d08b4add3ccc034d7a14bff957e7660e2f13302')).toBe('head 0d08b4add3ccc034d7a14bff957e7660e2f13302')
  })

  it('is idempotent, so a logger and the diagnostics writer can both apply it', () => {
    const once = redactLogDetails({ path: vaultNote, message: 'text', apiKey: 'sk-abc123', error: redactError(new Error('x')) })
    expect(redactLogDetails(once)).toEqual(once)
  })

  it('caps depth and array length', () => {
    let deep: Record<string, unknown> = { count: 1 }
    for (let level = 0; level < 8; level += 1) deep = { child: deep }
    expect(JSON.stringify(redactLogDetails(deep))).toContain('[redacted:object,1]')
    expect((redactLogDetails({ counts: Array.from({ length: 80 }, (_, index) => index) }) as { counts: number[] }).counts).toHaveLength(50)
  })

  it('keeps only the class, the code and the app-bundle frames of an error (OB5)', () => {
    const error = Object.assign(new Error(`Failed for ${absoluteNote}: Example Person has a diagnosis`), { code: 'ENOENT' })
    error.stack = [
      `Error: Failed for ${absoluteNote}`,
      `    at readNote (${home}/poutine/src/services/vaultRead.ts:12:5)`,
      '    at load (/Applications/Poutine.app/Contents/Resources/app.asar/out/main/index.js:120:9)',
      `    at dep (${home}/poutine/node_modules/pkg/index.js:1:1)`,
      '    at node:internal/process:1:1',
      'open@capacitor://localhost/assets/index-abc.js:3:10',
    ].join('\n')
    expect(redactError(error)).toEqual({
      errorClass: 'Error',
      code: 'ENOENT',
      frames: ['src/services/vaultRead.ts:12', 'out/main/index.js:120', 'assets/index-abc.js:3'],
    })
    expect(JSON.stringify(redactError(error))).not.toMatch(/Example|sample|clinic/u)
  })

  it('reduces non-Error throws and HTTP errors to their type and status', () => {
    expect(redactError('Example Person has a diagnosis')).toEqual({ errorClass: 'string' })
    expect(redactError({ name: 'Example Person has a diagnosis', status: 429 })).toEqual({ errorClass: 'object', status: 429 })
  })
})
