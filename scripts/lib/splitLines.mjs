/**
 * The one line split for scripts (item 89c).
 * Vault text stays on src/domain/markdownLineEndings.ts and VaultText.swift (item 52).
 * Python run scripts call runlib.split_lines, the same split in the module they already share.
 * @param {string} text
 * @returns {string[]}
 */
export function splitLines(text) {
  return text.split('\n')
}
