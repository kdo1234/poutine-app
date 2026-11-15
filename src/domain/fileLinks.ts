// File-link scanner and path normalizer (path-link index, unit PL-1). Pure and platform-neutral: no
// URL global, no TextDecoder, `/` separators only, so JavaScriptCore on iOS runs the same cases
// (shared/contracts/file-links/cases.json). Path comparison is case-insensitive on every platform:
// the key is the path after NFC, folded with toLowerCase.

import { nfcPath, pathCompareKey } from './textFold';

type FileLinkForm = 'inline' | 'image' | 'reference' | 'html';

export interface ScannedFileLink {
  form: FileLinkForm;
  /** The destination as written, markdown escapes removed, angle brackets and title dropped. */
  target: string;
}

export interface NormalizedFileTarget {
  /** Vault-relative, NFC, case as written. */
  path: string;
  /** NFC + toLowerCase of path: what two links are compared by. */
  key: string;
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function hexValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** Percent-decodes UTF-8; a malformed sequence stays as written. */
function percentDecode(text: string): string {
  if (text.indexOf('%') < 0) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const hi = ch === '%' && i + 2 < text.length ? hexValue(text.charCodeAt(i + 1)) : -1;
    const lo = hi >= 0 ? hexValue(text.charCodeAt(i + 2)) : -1;
    if (hi < 0 || lo < 0) {
      out += ch;
      i += 1;
      continue;
    }
    const lead = hi * 16 + lo;
    const extra = lead < 0x80 ? 0 : lead >= 0xf0 && lead < 0xf8 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 && lead < 0xe0 ? 1 : -1;
    let cp = extra === 0 ? lead : extra === 1 ? lead & 0x1f : extra === 2 ? lead & 0x0f : lead & 0x07;
    let ok = extra >= 0;
    for (let k = 1; ok && k <= extra; k += 1) {
      const at = i + 3 * k;
      const h = text[at] === '%' ? hexValue(text.charCodeAt(at + 1)) : -1;
      const l = h >= 0 ? hexValue(text.charCodeAt(at + 2)) : -1;
      const byte = h * 16 + l;
      if (h < 0 || l < 0 || (byte & 0xc0) !== 0x80) ok = false;
      else cp = cp * 64 + (byte & 0x3f);
    }
    const min = extra === 1 ? 0x80 : extra === 2 ? 0x800 : 0x10000;
    if (!ok || (extra > 0 && cp < min) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      out += ch;
      i += 1;
      continue;
    }
    out += String.fromCodePoint(cp);
    i += 3 * (extra + 1);
  }
  return out;
}

/**
 * Joins a decoded path onto a folder and resolves `.` and `..`. Null when the result leaves the vault
 * or is empty. Idempotent: resolving its own output against the vault root returns it unchanged.
 */
export function resolveVaultPath(path: string, fromFolder: string): string | null {
  const base = path.startsWith('/') ? [] : fromFolder.split('/');
  const out: string[] = [];
  for (const seg of [...base, ...path.split('/')]) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.length === 0 ? null : out.join('/');
}

/**
 * Turns a link destination into a vault path, or null when it is not a file link: a URL or other
 * scheme, a `#anchor`, an empty target, or a path outside the vault. A `?query` or `#fragment` is stripped.
 */
export function normalizeFileTarget(raw: string, fromFolder: string): NormalizedFileTarget | null {
  let target = raw.trim();
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
  if (target === '' || target.startsWith('#') || target.startsWith('//') || SCHEME.test(target)) return null;
  const cut = target.search(/[?#]/);
  if (cut >= 0) target = target.slice(0, cut);
  const resolved = resolveVaultPath(nfcPath(percentDecode(target)), nfcPath(fromFolder)); // an encoded edge space is part of the name, so no trim after decoding
  if (resolved === null) return null;
  const path = nfcPath(resolved);
  return { path, key: pathCompareKey(path) };
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

/** Reads one destination at `from` (after `(` or `]:`): `<...>` or a balanced bare run. */
function readDestination(text: string, from: number): string | null {
  let i = from;
  while (text[i] === ' ' || text[i] === '\t') i += 1;
  if (text[i] === '<') {
    let j = i + 1;
    while (j < text.length && text[j] !== '>' && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
    return text[j] === '>' ? unescapeMarkdown(text.slice(i + 1, j)) : null;
  }
  let depth = 0;
  let j = i;
  for (; j < text.length; j += 1) {
    const c = text[j];
    if (c === '\\') j += 1;
    else if (c === '(') depth += 1;
    else if (c === ')') {
      if (depth === 0) break;
      depth -= 1;
    } else if (c === ' ' || c === '\t' || c === '\n') break;
  }
  return j > i ? unescapeMarkdown(text.slice(i, j)) : null;
}

/** A line that closes a block opened by `fence`: up to three spaces, the fence, more fence characters, then spaces or tabs. */
function closesFence(line: string, fence: string): boolean {
  const indent = line.length - line.replace(/^ {0,3}/u, '').length;
  return line.startsWith(fence, indent) && /^[`~]*[ \t]*(?:[\r\u2028\u2029]|$)/u.test(line.slice(indent + fence.length));
}

/**
 * Fenced code blocks blanked to spaces (line breaks stay): a line of up to three spaces and three or more backticks or
 * tildes, that is not the last line, opens a block that runs to its closing fence line, or to the end when none follows.
 */
function blankFencedCode(markdown: string): string {
  let out = '';
  let fence: string | null = null;
  let start = 0;
  for (;;) {
    const newline = markdown.indexOf('\n', start);
    const line = markdown.slice(start, newline < 0 ? markdown.length : newline);
    let blank = fence !== null;
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
      if (open?.[1] && newline >= 0) {
        fence = open[1];
        blank = true;
      }
    } else if (closesFence(line, fence)) {
      fence = null;
    }
    out += blank ? ' '.repeat(line.length) : line;
    if (newline < 0) return out;
    out += '\n';
    start = newline + 1;
  }
}

function blankCode(markdown: string): string {
  const fenced = blankFencedCode(markdown);
  return fenced.replace(/(`+)[^`\n]?[\s\S]*?\1/g, (m) => (m.includes('\n\n') ? m : m.replace(/[^\n]/g, ' ')));
}

/** Every file-link candidate in the markdown, in source order. Targets are raw: normalize them separately. */
export function scanFileLinks(markdown: string): ScannedFileLink[] {
  const text = blankCode(markdown);
  const found: Array<ScannedFileLink & { at: number }> = [];
  for (const m of text.matchAll(/(?<!\\)(!?)\[((?:[^\][\\]|\\.)*)\]\(/g)) {
    const target = readDestination(text, m.index + m[0].length);
    if (target !== null) found.push({ at: m.index, form: m[1] ? 'image' : 'inline', target });
  }
  for (const m of text.matchAll(/^ {0,3}\[(?:[^\][\\]|\\.)+\]:/gm)) {
    const target = readDestination(text, m.index + m[0].length);
    if (target !== null) found.push({ at: m.index, form: 'reference', target });
  }
  for (const m of text.matchAll(/<[A-Za-z][^<>]*?\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    const target = m[1] ?? m[2] ?? m[3] ?? '';
    if (/\ssrc\s*=/.test(m[0]) || /\shref\s*=/.test(m[0])) found.push({ at: m.index, form: 'html', target });
  }
  return found.sort((a, b) => a.at - b.at).map(({ form, target }) => ({ form, target }));
}

/** The file links of one object: scanned, normalized against its folder, URLs/anchors/outside-vault dropped. */
export function extractFileLinks(markdown: string, fromFolder: string): Array<ScannedFileLink & NormalizedFileTarget> {
  const out: Array<ScannedFileLink & NormalizedFileTarget> = [];
  for (const link of scanFileLinks(markdown)) {
    const normalized = normalizeFileTarget(link.target, fromFolder);
    if (normalized) out.push({ ...link, ...normalized });
  }
  return out;
}
