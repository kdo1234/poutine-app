#!/usr/bin/env node
// MERGE-SAVE2: PoutineGitConflictResolving.resolveConflicts returns a ConflictResolverResult.
// A call whose value is bound (`let x = try await <r>.resolveConflicts(...)`) reads `.unresolved`.
// Usage: node scripts/dev/codemods/MERGE-SAVE2-resolver-result.mjs [--write] <file.swift>...
import { readFileSync, writeFileSync } from 'node:fs';

const write = process.argv.includes('--write');
const files = process.argv.slice(2).filter((arg) => arg !== '--write');
const call = /let \w+ = try await [\w.()]+?\.resolveConflicts\(/g;

/** The index just past the parenthesis that closes the one at `open`. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && --depth === 0) return i + 1;
  }
  throw new Error(`unbalanced call at ${open}`);
}

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const ends = [...text.matchAll(call)].map((match) => closing(text, match.index + match[0].length - 1));
  let out = text;
  for (const end of ends.reverse()) {
    if (out.startsWith('.unresolved', end)) continue;
    out = `${out.slice(0, end)}.unresolved${out.slice(end)}`;
  }
  console.log(`${file}: ${ends.length} call(s)`);
  if (write && out !== text) writeFileSync(file, out);
}
