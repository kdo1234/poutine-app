/** A self-describing file version (`version N bytes M` header, filler, `end N` footer):
 *  a chaos test can tell a complete file from a torn one. */
export function chaosVersionText(version: number, bytes: number) {
  const header = `version ${version} bytes ${bytes}\n`
  const footer = `\nend ${version}\n`
  return header + 'x'.repeat(Math.max(0, bytes - header.length - footer.length)) + footer
}

/** The version of a complete self-describing file, or how it is torn. */
export function chaosCompleteVersion(text: string): number | string {
  const header = /^version (\d+) bytes (\d+)\n/u.exec(text)
  if (!header) return `torn: no header (${text.length} bytes)`
  const [, version, bytes] = header
  if (text.length !== Number(bytes)) return `torn: ${text.length} of ${bytes} bytes`
  if (!text.endsWith(`\nend ${version}\n`)) return 'torn: footer missing'
  return Number(version)
}
