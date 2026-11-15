export const coveredElsewhereListRel: string

export declare function isTypesOnlySource(rel: string, text: string): boolean

export type SiblingSource = string | { rel: string, text?: string }

export declare function filesWithoutSiblingTest(
  files: readonly SiblingSource[],
  options?: { coveredElsewhere?: readonly string[] },
): string[]

export declare function coveredElsewhereProblems(
  entries: readonly string[],
  input: { files: readonly { rel: string, text: string }[], committed?: readonly string[] | null },
): string[]

export declare function repoCoveredElsewhereProblems(root?: string): string[]
