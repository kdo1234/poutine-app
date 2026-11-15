import { splitLines } from './splitLines.mjs'
// L10N-13 (D7): the hand-rolled display formats a ratchet counts, outside src/domain/appLocale.ts:
// `toFixed` in .tsx and in the .ts files under src/app and src/components, KB/MB/GB and KiB/MiB/GiB unit
// literals, a byte count divided by 1024 twice, and relative-time ("... ago", "just now") literals.
// Comment lines do not count. formatNumber, formatBytes, formatDuration and formatRelative are the owners.
export const displayFormatOwner = 'src/domain/appLocale.ts'

const rules = {
  'display-tofixed-tsx': { file: /\.tsx$|^src\/(?:app|components)\/.*\.ts$/u, line: /\.toFixed\(/u },
  'display-bytes': { file: /\.(?:ts|tsx)$/u, line: /`[^`]*\}\s?(?:KB|MB|GB)\b|['"`](?:KB|MB|GB)['"`]|\b(?:KB|MB|GB)`|\b(?:[KMG]iB)\b|\/\s*1024\s*\/\s*1024\b/u },
  'display-relative': { file: /\.(?:ts|tsx)$/u, line: /[`'"][^`'"]*\bago\b|[`'"]just now\b|\byesterday['"`]/u },
}

/** The 1-based lines of `text` each rule counts, by rule name. */
export function displayFormatLines(rel, text) {
  const found = Object.fromEntries(Object.keys(rules).map((name) => [name, []]))
  if (rel === displayFormatOwner) return found
  splitLines(text).forEach((line, index) => {
    if (/^\s*(?:\/\/|\*|\/\*)/u.test(line)) return
    for (const [name, rule] of Object.entries(rules)) if (rule.file.test(rel) && rule.line.test(line)) found[name].push(index + 1)
  })
  return found
}
