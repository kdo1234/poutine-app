/** One staged Learn file: bytes to write, or a reason to skip it. */
export type LearnFilePayload = { bytes: Uint8Array } | { skip: string }

export type LearnFileSkip = { relPath: string; skip: string }

/**
 * Fetch every manifest path together, then write the files that loaded, in
 * manifest order. A fetch or a write that fails is a skip and does not stop
 * the others. The kernel seals its network only after this returns.
 */
export async function stageLearnFilesTogether(
  files: readonly string[],
  fetchFile: (relPath: string) => Promise<LearnFilePayload>,
  writeFile: (relPath: string, bytes: Uint8Array) => void,
): Promise<LearnFileSkip[]> {
  const fetched = await Promise.all(files.map(async (relPath) => {
    try {
      return { relPath, result: await fetchFile(relPath) }
    } catch (error) {
      return { relPath, result: { skip: String(error) } }
    }
  }))
  const skipped: LearnFileSkip[] = []
  for (const item of fetched) {
    if ('skip' in item.result) {
      skipped.push({ relPath: item.relPath, skip: item.result.skip })
      continue
    }
    try {
      writeFile(item.relPath, item.result.bytes)
    } catch (error) {
      skipped.push({ relPath: item.relPath, skip: String(error) })
    }
  }
  return skipped
}
