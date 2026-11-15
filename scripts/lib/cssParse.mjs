/**
 * CSS parse check for the commit gate's fail-fast stage (TOOLS-1 CSS-PARSE): a stray `{,` in five CSS files
 * passed a full commit gate and only the simulator build caught it. postcss (the parser vite already runs the
 * CSS through) parses each changed .css file in milliseconds and names the file, line and reason.
 */
import { readFileSync } from 'node:fs'
import postcss from 'postcss'

const cssFile = /\.css$/u

/** The changed files this check parses. */
export const cssFilesOf = (files) => files.filter((file) => cssFile.test(file))

/** One `file:line:column: reason` line per CSS file in `files` (repo-relative) that does not parse. `read` maps a path to its text. */
export function cssParseProblems(files, read = (file) => readFileSync(file, 'utf8')) {
  const problems = []
  for (const file of cssFilesOf(files)) {
    try {
      postcss.parse(read(file), { from: file })
    } catch (error) {
      problems.push(`${file}:${error.line ?? 0}:${error.column ?? 0}: ${error.reason ?? error.message}`)
    }
  }
  return problems
}
