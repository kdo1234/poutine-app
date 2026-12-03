const swiftCommentOrString = /"""[\s\S]*?"""|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/gu

/** Swift source with its comments blanked (strings and line numbers stay), so commented-out code satisfies no guard. Nested block comments are not handled. */
export function swiftWithoutComments(source: string): string {
  return source.replace(swiftCommentOrString, (found) => (found.startsWith('"') ? found : found.replace(/[^\n]/gu, ' ')))
}
