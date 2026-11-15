// scripts/dev/refs-sections.mjs: argument parsing and capped output shared by tsrefs.mjs and swiftrefs.mjs.
//
// A call can ask about several names (`tsrefs A B C`) and a name search (`--find <regex>`). Each one is answered
// as a section; with more than one section each gets a `== <title>` header and a fair share of the ~6 KB output
// cap: sections that need less than an equal share keep only what they need, and the rest is split between the
// others. A section that is cut says so under its own header. A single section prints exactly as before, with no
// header and the whole cap.
export const OUTPUT_CAP = 6000

/** Splits argv into the values of `valueFlags`, the presence of `boolFlags` and the remaining names. A value flag
 * given without a value is reported in `missing`. */
export function parseRefsArgs(argv, { valueFlags = [], boolFlags = [] } = {}) {
  const values = {}, bools = {}, names = [], missing = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (valueFlags.includes(a)) {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) missing.push(a)
      else { values[a] = v; i += 1 }
    } else if (boolFlags.includes(a)) bools[a] = true
    else names.push(a)
  }
  return { values, bools, names, missing }
}

/** The case-insensitive RegExp of a `--find` value, or null when it does not compile. */
export function findRegex(source) {
  try { return new RegExp(source, 'i') } catch {
    // best-effort: a pattern that does not compile is not a search
    return null
  }
}

const size = (lines) => lines.reduce((n, l) => n + l.length + 1, 0)

// Emits the lines that fit in `budget`; the first one that does not is replaced by `note`.
function capped(lines, budget, note) {
  const out = []
  let left = budget
  for (const line of lines) {
    left -= line.length + 1
    if (left < 0) { out.push(note); break }
    out.push(line)
  }
  return out
}

/** Each section's byte allowance: water-filling, so small sections keep what they need and the rest share evenly. */
export function fairShares(needs, total) {
  const shares = new Array(needs.length).fill(0)
  let left = total
  const order = needs.map((n, i) => i).sort((a, b) => needs[a] - needs[b])
  order.forEach((idx, k) => {
    const fair = Math.floor(left / (order.length - k))
    shares[idx] = Math.min(needs[idx], fair)
    left -= shares[idx]
  })
  return shares
}

/**
 * Renders `sections` ([{ title, code, lines }]) under the ~6 KB cap. `hint` names the narrowing flags for the cut
 * note. Returns { code, text }: the single section's code, or the highest code of several (1 when any name missed).
 */
export function renderSections(sections, hint) {
  if (sections.length === 1) {
    const [s] = sections
    return { code: s.code, text: capped(s.lines, OUTPUT_CAP, `… (output capped at ~6 KB: narrow with ${hint})`).join('\n') }
  }
  const headers = sections.map((s) => `== ${s.title}`)
  const shares = fairShares(sections.map((s) => size(s.lines)), OUTPUT_CAP - size(headers))
  const out = []
  sections.forEach((s, i) => {
    out.push(headers[i])
    const note = `… (${s.title}: cut at its ~${shares[i]}-byte share of the ~6 KB cap: ask for it alone or narrow with ${hint})`
    out.push(...capped(s.lines, shares[i], note))
  })
  return { code: Math.max(...sections.map((s) => s.code)), text: out.join('\n') }
}
