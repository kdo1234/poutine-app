const valuedFlags = new Set(['--vault', '--profile'])

/** File paths on a process command line. The executable, flags, and poutine:// links are not files. */
export function commandLineFiles(argv: readonly string[]): string[] {
  const files: string[] = []
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (arg === '.' || arg === '' || arg === process.cwd()) continue
    if (arg.startsWith('--')) {
      if (valuedFlags.has(arg)) index += 1
      continue
    }
    if (arg.startsWith('-') || arg.startsWith('poutine:')) continue
    files.push(arg)
  }
  return files
}
