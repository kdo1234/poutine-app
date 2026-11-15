#!/usr/bin/env node
import { splitLines } from '../../lib/splitLines.mjs'
// Codemod for plan item 87: under noUncheckedIndexedAccess, rewrite test reads `list[i]` that tsc
// flags as possibly undefined into `at(list, i)` (src/test/at.ts), which throws a named error.
// Usage: node scripts/dev/codemods/87-at-helper.mjs [--apply] <tsc-output.txt>...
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
const helperFile = path.join(root, 'src/test/at.ts');
const errs = new Map();
for (const input of inputs) {
  for (const line of splitLines(fs.readFileSync(input, 'utf8'))) {
    const m = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line);
    if (!m) continue;
    const file = path.resolve(root, m[1]);
    if (!errs.has(file)) errs.set(file, []);
    errs.get(file).push({ line: +m[2], col: +m[3], code: +m[4], msg: m[5] });
  }
}

// `const row = rows[0]; row.x`: the flagged variable is declared from an index read; wrap that read.
function declaredFromIndex(sf, pos, name) {
  let node;
  const find = (n) => (n.getStart(sf) <= pos && pos < n.getEnd() ? ((node = n), ts.forEachChild(n, find)) : undefined);
  ts.forEachChild(sf, find);
  for (let cur = node; cur; cur = cur.parent) {
    const stmts = ts.isBlock(cur) || ts.isSourceFile(cur) || ts.isModuleBlock(cur) || ts.isCaseClause(cur) ? cur.statements : undefined;
    if (!stmts) continue;
    for (const st of stmts) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) {
          let init = d.initializer;
          while (ts.isParenthesizedExpression(init)) init = init.expression;
          return ts.isElementAccessExpression(init) ? init : undefined;
        }
      }
    }
  }
  return undefined;
}

const derefs = (node) => {
  const p = node.parent;
  return (
    p &&
    ((ts.isPropertyAccessExpression(p) && p.expression === node) ||
      (ts.isElementAccessExpression(p) && p.expression === node) ||
      (ts.isCallExpression(p) && p.expression === node) ||
      (ts.isNonNullExpression(p) && p.expression === node))
  );
};

let changedFiles = 0;
let rewrites = 0;
let skipped = 0;
for (const [file, list] of errs) {
  if (file === helperFile || !fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  NAME = hasLocalAt(sf) ? 'itemAt' : 'at';
  const chosen = new Set();
  const atPos = new Map();
  const collect = (node) => {
    if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) {
      const s = node.getStart(sf);
      if (!atPos.has(s)) atPos.set(s, []);
      atPos.get(s).push(node);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  for (const e of list) {
    const pos = ts.getPositionOfLineAndCharacter(sf, e.line - 1, e.col - 1);
    const nodes = (atPos.get(pos) ?? []).sort((a, b) => a.getEnd() - b.getEnd());
    let pick;
    if (e.code === 18048) {
      const name = /^'(.*)' is possibly/.exec(e.msg)?.[1];
      pick = nodes.find((n) => n.getText(sf) === name);
      if (!pick && name && /^[A-Za-z_$][\w$]*$/.test(name)) pick = declaredFromIndex(sf, pos, name);
    } else if (e.code === 2532) {
      pick = nodes.find((n) => ts.isElementAccessExpression(n) && derefs(n) && !chosen.has(n));
    } else {
      pick = [...nodes].reverse().find((n) => ts.isElementAccessExpression(n) && !derefs(n));
    }
    if (pick) chosen.add(pick);
    else skipped++;
  }
  if (chosen.size === 0) continue;
  const render = (node) => {
    if (chosen.has(node)) return ts.isPropertyAccessExpression(node) ? `${NAME}(${render(node.expression)}, '${node.name.text}')` : `${NAME}(${render(node.expression)}, ${render(node.argumentExpression)})`;
    let out = '';
    let cursor = node.getStart(sf);
    const kids = [];
    ts.forEachChild(node, (c) => kids.push(c));
    for (const c of kids) {
      if (!contains(c)) continue;
      out += text.slice(cursor, c.getStart(sf)) + render(c);
      cursor = c.getEnd();
    }
    return out + text.slice(cursor, node.getEnd());
  };
  const contains = (n) => [...chosen].some((c) => c.getStart(sf) >= n.getStart(sf) && c.getEnd() <= n.getEnd());
  // top-level chosen nodes: not inside another chosen node
  const tops = [...chosen].filter((c) => ![...chosen].some((o) => o !== c && o.getStart(sf) <= c.getStart(sf) && o.getEnd() >= c.getEnd()));
  tops.sort((a, b) => b.getStart(sf) - a.getStart(sf));
  let next = text;
  for (const t of tops) next = next.slice(0, t.getStart(sf)) + render(t) + next.slice(t.getEnd());
  if (!/import\s*\{[^}]*\bat\b[^}]*\}\s*from\s*['"](?:[^'"]*test\/|\.\/)at['"]/.test(next)) {
    let rel = path.relative(path.dirname(file), path.join(root, 'src/test/at')).replaceAll(path.sep, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const sf2 = ts.createSourceFile(file, next, ts.ScriptTarget.Latest, true);
    const imports = sf2.statements.filter(ts.isImportDeclaration);
    const line = `import { ${NAME === 'at' ? 'at' : `at as ${NAME}`} } from '${rel}';\n`;
    const insertAt = imports.length ? imports[imports.length - 1].getEnd() : 0;
    next = imports.length ? next.slice(0, insertAt) + '\n' + line.trimEnd() + next.slice(insertAt) : line + next;
  }
  rewrites += chosen.size;
  changedFiles++;
  if (apply) fs.writeFileSync(file, next);
}
console.log(`${apply ? 'applied' : 'dry run'}: ${rewrites} reads in ${changedFiles} files, ${skipped} errors left for hand edits`);
