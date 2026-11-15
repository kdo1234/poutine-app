export declare const scanExcludeDirNames: readonly string[]
export declare const vendoredBundlePaths: readonly string[]
export declare const scanExcludeGlobs: readonly string[]
export declare function isScanExcluded(rel: string): boolean
export declare function walkRepoFiles(
  root: string,
  roots: readonly string[],
  options?: { extensions?: ReadonlySet<string> | null; skipDirNames?: readonly string[] },
): Generator<{ path: string; rel: string; ext: string }>
