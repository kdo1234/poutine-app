#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Codemod for plan item 87 (companion to 87-at-helper.mjs): `const [a, b] = list` where tsc flags `a`
// as possibly undefined becomes `const [, b] = list; const a = at(list, 0)` (list must be a plain
// identifier or property chain so it is evaluated once either way).
// Usage: node scripts/dev/codemods/87-at-destructure.mjs [--apply] <tsc-output.txt>...
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

let NAME = 'at'; // becomes 'itemAt' for a file that declares its own `at`
const hasLocalAt = (sf) => {
  let found = false;
  const walk = (n) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === 'at') found = true;
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
};
const apply = process.argv.includes('--apply');
const inputs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const root = process.cwd();
const errs = new Map();
for (const input of inputs) {
  for (const line of splitLines(fs.readFileSync(input, 'utf8'))) {
    const m = /^(.+?)\((\d+),(\d+)\): error TS18048: '([A-Za-z_$][\w$]*)' is possibly/.exec(line);
    if (!m) continue;
    const file = path.resolve(root, m[1]);
    if (!errs.has(file)) errs.set(file, []);
    errs.get(file).push({ line: +m[2], col: +m[3], name: m[4] });
  }
}
const simple = (e) => ts.isIdentifier(e) || (ts.isPropertyAccessExpression(e) && simple(e.expression)) || e.kind === ts.SyntaxKind.ThisKeyword;
let total = 0;
function indentOf(n) {
  const t = n.getSourceFile().text;
  const ls = t.lastIndexOf('\n', n.getStart() - 1) + 1;
  return /^[ \t]*/.exec(t.slice(ls))[0];
}
for (const [file, list] of errs) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  NAME = hasLocalAt(sf) ? 'itemAt' : 'at';
  const want = new Set(list.map((e) => e.name));
  const edits = [];
  const visit = (n) => {
    if (ts.isVariableStatement(n) && n.declarationList.declarations.length === 1) {
      const d = n.declarationList.declarations[0];
      if (ts.isArrayBindingPattern(d.name) && d.initializer) {
        const els = d.name.elements;
        const hits = [];
        els.forEach((el, i) => {
          if (ts.isBindingElement(el) && !el.dotDotDotToken && !el.initializer && ts.isIdentifier(el.name) && want.has(el.name.text)) hits.push([el, i]);
        });
        if (hits.length) {
          const kind = (n.declarationList.flags & ts.NodeFlags.Const) !== 0 ? 'const' : 'let';
          const hitSet = new Set(hits.map(([el]) => el));
          const rest = els.map((el) => (hitSet.has(el) ? '' : el.getText(sf)));
          const allFlagged = els.every((el) => !ts.isBindingElement(el) || hitSet.has(el));
          const needsTmp = !simple(d.initializer) && !(allFlagged && hits.length === 1);
          const tmp = `${hits[0][0].name.text}Source`;
          const src = needsTmp ? tmp : d.initializer.getText(sf);
          const out = [];
          if (needsTmp) out.push(`const ${tmp} = ${d.initializer.getText(sf)}`);
          if (!allFlagged) out.push(`${kind} [${rest.join(', ')}]${d.type ? `: ${d.type.getText(sf)}` : ''} = ${src}`);
          for (const [el, i] of hits) out.push(`${kind} ${el.name.text} = ${NAME}(${src}, ${i})`);
          edits.push([n.getStart(sf), n.getEnd(), out.join('\n' + indentOf(n))]);
          total += hits.length;
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!edits.length) continue;
  let next = text;
  for (const [s, e, r] of edits.sort((a, b) => b[0] - a[0])) next = next.slice(0, s) + r + next.slice(e);
  if (!/import\s*\{[^}]*\bat\b[^}]*\}\s*from\s*['"](?:[^'"]*test\/|\.\/)at['"]/.test(next)) {
    let rel = path.relative(path.dirname(file), path.join(root, 'src/test/at')).replaceAll(path.sep, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const sf2 = ts.createSourceFile(file, next, ts.ScriptTarget.Latest, true);
    const imports = sf2.statements.filter(ts.isImportDeclaration);
    const line = `import { ${NAME === 'at' ? 'at' : `at as ${NAME}`} } from '${rel}';`;
    next = imports.length ? next.slice(0, imports.at(-1).getEnd()) + '\n' + line + next.slice(imports.at(-1).getEnd()) : line + '\n' + next;
  }
  if (apply) fs.writeFileSync(file, next);
}
console.log(`${apply ? 'applied' : 'dry run'}: ${total} destructured elements`);
