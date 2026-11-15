import { searchNormalForm } from './textFold'

// Email is the canonical person key (people-email-keyed.md
// §2.1). Normalization is deliberately conservative. Swift runs these
// functions through the person identity bundle (PoutineSyncCore
// PersonIdentity.swift). Both sides assert
// shared/contracts/person/email-normalization.json:
//   trim → strip mailto:/display-name wrappers → NFC → lowercase the whole
//   address → domain labels to punycode, trailing dot stripped → basic shape
//   check. Gmail dots and +tags are NOT folded for identity; mailboxKey()
//   folds them only to *suggest* merges. People are never merged without the
//   user (FR69): a shared address is only ever a suggestion.

/** `/^[^@\s]+@[^@\s]+\.[^@\s]+$/u` without its backtracking: one `@` after a local part, no space, a dot inside the domain. */
function hasEmailShape(email: string): boolean {
  const at = email.indexOf('@')
  if (at < 1 || email.indexOf('@', at + 1) >= 0 || /\s/u.test(email)) return false
  return email.slice(at + 2, -1).includes('.')
}

export function normalizeEmail(raw: string | null | undefined): string {
  let value = String(raw ?? '').trim()
  if (!value) return ''
  const angle = /<([^<>]*)>$/u.exec(value)
  if (angle) value = (angle[1] ?? '').trim()
  if (/^mailto:/iu.test(value)) value = value.slice('mailto:'.length).split('?')[0]?.trim() ?? ''
  value = searchNormalForm(value).toLowerCase()
  const at = value.indexOf('@')
  if (at <= 0 || at !== value.lastIndexOf('@')) return ''
  const local = value.slice(0, at)
  const domain = asciiDomain(value.slice(at + 1).replace(/\.$/u, ''))
  if (!domain) return ''
  const email = `${local}@${domain}`
  return hasEmailShape(email) ? email : ''
}

/** Mailbox identity used only for "possible duplicate" suggestions: Gmail and
 *  Googlemail ignore dots and +tags in the local part. Every other domain's
 *  key is the normalized address itself. */
export function mailboxKey(raw: string | null | undefined): string {
  const email = normalizeEmail(raw)
  if (!email) return ''
  const at = email.indexOf('@')
  const domain = email.slice(at + 1)
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') return email
  const local = (email.slice(0, at).split('+')[0] ?? '').replaceAll('.', '')
  return local ? `${local}@gmail.com` : email
}

/** Normalizes every address, drops invalid ones and duplicates, and keeps the
 *  first-seen order (the first entry is the conventional primary). */
export function normalizeEmailList(values: readonly unknown[] | null | undefined): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values ?? []) {
    const email = normalizeEmail(typeof value === 'string' ? value : '')
    if (email && !seen.has(email)) {
      seen.add(email)
      result.push(email)
    }
  }
  return result
}

// Placeholder and role mailboxes: many different people are filed under them
// (none@example.com on three contacts, a shared team@), so sharing one never
// suggests that two people are one on its own (FR70).
const placeholderOrRoleLocalParts = new Set([
  'none', 'nobody', 'null', 'nil', 'na', 'unknown', 'placeholder', 'example', 'test', 'user',
  'noreply', 'no-reply', 'no_reply', 'donotreply', 'do-not-reply', 'do_not_reply',
  'team', 'all', 'everyone', 'staff', 'group', 'info', 'admin', 'administrator', 'support', 'help',
  'contact', 'hello', 'office', 'sales', 'billing', 'accounts', 'finance', 'hr', 'jobs', 'careers',
  'marketing', 'press', 'mail', 'email', 'security', 'abuse', 'postmaster', 'webmaster', 'hostmaster',
  'notifications', 'notification', 'alerts', 'newsletter', 'news', 'service', 'feedback',
])

/** A placeholder or role address (none@, noreply@, team@, …; any case, any +tag): never a
 *  reason on its own to suggest that two people are one. */
export function isPlaceholderOrRoleEmail(raw: string | null | undefined): boolean {
  const email = normalizeEmail(raw)
  if (!email) return false
  return placeholderOrRoleLocalParts.has(email.slice(0, email.indexOf('@')).split('+')[0] ?? '')
}

function asciiDomain(domain: string): string {
  if (!domain) return ''
  const labels = domain.split('.')
  if (labels.some((label) => !label)) return ''
  const encoded: string[] = []
  for (const label of labels) {
    // eslint-disable-next-line no-control-regex -- ASCII range check
    if (/^[\x00-\x7f]*$/u.test(label)) {
      encoded.push(label)
      continue
    }
    const punycode = punycodeEncode(label)
    if (!punycode) return ''
    encoded.push(`xn--${punycode}`)
  }
  return encoded.join('.')
}

// RFC 3492 Bootstring encoder with the Punycode parameters.
const base = 36
const tMin = 1
const tMax = 26
const skew = 38
const damp = 700
const initialBias = 72
const initialN = 128

function punycodeDigit(value: number) {
  return String.fromCharCode(value < 26 ? 97 + value : 22 + value)
}

function adaptBias(delta: number, numPoints: number, firstTime: boolean) {
  let scaled = firstTime ? Math.floor(delta / damp) : delta >> 1
  scaled += Math.floor(scaled / numPoints)
  let k = 0
  while (scaled > ((base - tMin) * tMax) >> 1) {
    scaled = Math.floor(scaled / (base - tMin))
    k += base
  }
  return k + Math.floor(((base - tMin + 1) * scaled) / (scaled + skew))
}

function punycodeEncode(label: string): string {
  const codePoints = Array.from(label, (char) => char.codePointAt(0) ?? 0)
  let output = codePoints.filter((point) => point < 0x80).map((point) => String.fromCharCode(point)).join('')
  const basicCount = output.length
  let handled = basicCount
  if (basicCount > 0) output += '-'
  let n = initialN
  let delta = 0
  let bias = initialBias
  while (handled < codePoints.length) {
    const next = Math.min(...codePoints.filter((point) => point >= n))
    delta += (next - n) * (handled + 1)
    if (!Number.isSafeInteger(delta)) return ''
    n = next
    for (const point of codePoints) {
      if (point < n) delta += 1
      if (point !== n) continue
      let q = delta
      for (let k = base; ; k += base) {
        const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias
        if (q < t) break
        output += punycodeDigit(t + ((q - t) % (base - t)))
        q = Math.floor((q - t) / (base - t))
      }
      output += punycodeDigit(q)
      bias = adaptBias(delta, handled + 1, handled === basicCount)
      delta = 0
      handled += 1
    }
    delta += 1
    n += 1
  }
  return output
}
