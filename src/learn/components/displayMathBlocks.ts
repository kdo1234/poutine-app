

/**
 * remark-math only treats `$$` as display math when the fences sit on their own lines; the pages
 * write a formula as `$$ … $$` on one line, which would otherwise render inline, at text size.
 */
export function displayMathBlocks(markdown: string): string {
  return markdown.replace(/^[ \t]*\$\$([^\n$]+)\$\$[ \t]*$/gmu, (_match, body: string) => `$$\n${body.trim()}\n$$`)
}
