import { describe, expect, it } from 'vitest'
import { safeExternalUrl } from './safeExternalUrl'

describe('safeExternalUrl (SEC-2)', () => {
  it('passes http(s), mailto and poutine links, normalized', () => {
    expect(safeExternalUrl(' https://example.com/a b ')).toBe('https://example.com/a%20b')
    expect(safeExternalUrl('http://192.168.1.20:11434/')).toBe('http://192.168.1.20:11434/')
    expect(safeExternalUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com')
    expect(safeExternalUrl('poutine://object/task_abc')).toBe('poutine://object/task_abc')
    expect(safeExternalUrl('HTTPS://EXAMPLE.COM')).toBe('https://example.com/')
  })

  it('refuses every other scheme, credentials, relative URLs and non-strings', () => {
    for (const raw of [
      'javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd',
      'tel:5551234', 'sms:5551234', 'vbscript:x', 'blob:https://example.com/x', 'facetime://x', 'shortcuts://run-shortcut?name=x',
      'https://user:pw@example.com/', 'https://user@example.com/', '/relative/path', '#anchor', 'example.com', '', '   ',
    ]) {
      expect(safeExternalUrl(raw), raw).toBeNull()
    }
    expect(safeExternalUrl(undefined)).toBeNull()
    expect(safeExternalUrl(42)).toBeNull()
  })
})
