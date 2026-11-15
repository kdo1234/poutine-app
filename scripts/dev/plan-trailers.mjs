import { splitLines } from '../lib/splitLines.mjs'
// Plan-Item trailers must be real git trailers: a `Plan-Item:` or `Plan-Item-Done:` line that git does not parse as
// a trailer (it sits in a paragraph above the last one, e.g. split from Co-Authored-By by a blank line) is invisible
// to the status page, which reads trailers only. Two merged commits once lost their Done that way. The commit gate
// refuses such a message before its steps run (scripts/gate.mjs).

export const planTrailerFix = 'keep Plan-Item lines in the last paragraph, with Co-Authored-By'
const planLine = /^Plan-Item(?:-Done)?:/

/** the body's Plan-Item lines that are not among the parsed trailers (`git interpret-trailers --parse` output) */
export function strayPlanItemLines(message, parsedTrailers) {
  const parsed = new Set(splitLines(parsedTrailers).map((line) => line.trim()).filter(Boolean))
  return splitLines(message
    )
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => planLine.test(line) && !parsed.has(line))
}

/** one problem line per message with stray Plan-Item lines; `label` names the message (a commit or "this commit") */
export function planTrailerProblem(label, message, parsedTrailers) {
  const stray = strayPlanItemLines(message, parsedTrailers)
  return stray.length ? `${label}: ${stray.join(', ')} is not a git trailer; ${planTrailerFix}` : null
}

/**
 * Whether a COMMIT_EDITMSG file is the message of the commit being made rather than one left behind by a commit
 * already made. Newer than HEAD's second is new; written in HEAD's own second it is new only when its text is not
 * the message HEAD was made with. The gate (workingTreeCommitMessage) uses this rule.
 */
export function isNewCommitMessage({ writtenSecond, headSecond, fileText, headMessage }) {
  if (writtenSecond > headSecond) return true
  return writtenSecond === headSecond && fileText.trim() !== headMessage.trim()
}
