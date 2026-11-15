#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Undo helper for 87-at-helper.mjs: `at(X, 'name')` that tsc rejects (TS2571/TS2349/TS2304 lines) goes back to `X.name`.
// Usage: node scripts/dev/codemods/87-at-unprop.mjs [--apply] <tsc-output.txt>
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const apply = process.argv.includes('--apply');
const bad = new Map();
for (const input of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
  for (const line of splitLines(fs.readFileSync(input, 'utf8'))) {
    const m = /^(.+?)\((\d+),(\d+)\): error TS(2571|2349)/.exec(line);
    if (!m) continue;
    const key = path.resolve(m[1]);
    if (!bad.has(key)) bad.set(key, []);
    bad.get(key).push(+m[2]);
  }
}
let n = 0;
for (const [file, lines] of bad) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  const walk = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(at|itemAt)$/.test(node.expression.text) && node.arguments.length === 2 && ts.isStringLiteral(node.arguments[1])) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const name = node.arguments[1].text;
      if (lines.includes(line) && /^[A-Za-z_$][\w$]*$/.test(name)) {
        const a = node.arguments[0];
        const inner = a.getText(sf);
        const base = /^[\w$.]+(\(.*\))?$/.test(inner) || ts.isParenthesizedExpression(a) ? inner : `(${inner})`;
        edits.push([node.getStart(sf), node.getEnd(), `${base}.${name}`]);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  let next = text;
  const kept = edits.filter(([s, e]) => !edits.some(([s2, e2]) => (s2 < s && e2 >= e) || (s2 <= s && e2 > e)));
  for (const [s, e, r] of kept.sort((a, b) => b[0] - a[0])) { next = next.slice(0, s) + r + next.slice(e); n++; }
  if (apply) fs.writeFileSync(file, next);
}
console.log(`${apply ? 'applied' : 'dry run'}: ${n} property reads restored`);
