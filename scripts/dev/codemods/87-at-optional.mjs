#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Companion to 87-at-helper.mjs: `at(a?.list, 0)` fails to type check (TS2769) because `a?.list` may be
// undefined; make the test fail loudly instead: `at(a?.list ?? [], 0)` (`?? {}` for a string key).
// Usage: node scripts/dev/codemods/87-at-optional.mjs [--apply] <tsc-output.txt>
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const apply = process.argv.includes('--apply');
const bad = new Map();
for (const input of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
  for (const line of splitLines(fs.readFileSync(input, 'utf8'))) {
    const m = /^(.+?)\((\d+),(\d+)\): error TS2769/.exec(line);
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
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(at|itemAt)$/.test(node.expression.text) && node.arguments.length === 2) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const a = node.arguments[0];
      if (lines.includes(line) && /\?\./.test(a.getText(sf))) {
        edits.push([a.getEnd(), ts.isStringLiteral(node.arguments[1]) ? ' ?? {}' : ' ?? []']);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);
  let next = text;
  for (const [pos, ins] of edits.sort((a, b) => b[0] - a[0])) { next = next.slice(0, pos) + ins + next.slice(pos); n++; }
  if (apply) fs.writeFileSync(file, next);
}
console.log(`${apply ? 'applied' : 'dry run'}: ${n} optional reads`);
