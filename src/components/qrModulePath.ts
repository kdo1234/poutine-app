

/** Light modules around the symbol (the QR spec's quiet zone). */
export const QUIET_ZONE_MODULES = 4

/** One `M x y h w v1 h-w z` run per horizontal stretch of dark modules; '' for a malformed matrix. */
export function qrModulePath(modules: readonly string[]): string {
  if (modules.length === 0 || modules.some((row) => row.length !== modules.length || !/^[01]+$/.test(row))) return ''
  const runs: string[] = []
  modules.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (row[x] !== '1') { x += 1; continue }
      const start = x
      while (x < row.length && row[x] === '1') x += 1
      runs.push(`M${start + QUIET_ZONE_MODULES} ${y + QUIET_ZONE_MODULES}h${x - start}v1h-${x - start}z`)
    }
  })
  return runs.join('')
}
