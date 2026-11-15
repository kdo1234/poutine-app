#!/usr/bin/env node
// Codemod for plan item 87, checker-driven: compiles the four test-bearing projects with
// noUncheckedIndexedAccess and, for each diagnostic, finds the exact expression tsc flagged
// (an argument, a property value, a JSX attribute, a dereferenced object, a variable) and rewrites the
// index read behind it to `at(list, i)` from src/test/at.ts. A variable declared from an index read gets
// the wrap on its declaration; names destructured from an array are written to <out>.names for
// 87-at-destructure.mjs. Usage: node scripts/dev/codemods/87-at-checker.mjs [--apply] <out-prefix>
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const apply = process.argv.includes('--apply');
const outPrefix = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '/dev/null';
const root = process.cwd();
const configs = ['app', 'node', 'playwright', 'electron-e2e'].map((n) => `tsconfig.${n}.json`);
const perFile = new Map(); // file -> Set<key> of start:end
const names = [];
const left = [];

const strip = (e) => {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  return e;
};

for (const cfgName of configs) {
  const cfg = ts.getParsedCommandLineOfConfigFile(path.join(root, cfgName), { noUncheckedIndexedAccess: true, noEmit: true, incremental: false, composite: false, tsBuildInfoFile: undefined }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  const program = ts.createProgram({ rootNames: cfg.fileNames, options: { ...cfg.options, noUncheckedIndexedAccess: true, noEmit: true, incremental: false, composite: false }, projectReferences: cfg.projectReferences });
  const checker = program.getTypeChecker();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes('node_modules')) continue;
    const diags = program.getSemanticDiagnostics(sf).filter((d) => d.start !== undefined && [2322, 2345, 2532, 18048, 2488, 2538, 2722, 2769, 2339].includes(d.code));
    if (!diags.length) continue;
    const mark = (n) => {
      if (!perFile.has(sf.fileName)) perFile.set(sf.fileName, new Map());
      perFile.get(sf.fileName).set(`${n.getStart(sf)}:${n.getEnd()}`, n);
    };
    for (const d of diags) {
      // deepest node whose span equals the diagnostic
      let found;
      const walk = (n) => {
        if (n.getStart(sf) <= d.start && d.start + d.length <= n.getEnd()) {
          if (n.getStart(sf) === d.start && n.getEnd() === d.start + d.length) found = found ?? n;
          ts.forEachChild(n, walk);
        }
      };
      walk(sf);
      let e = found;
      if (!e) {
        // a span that is only a keyword (`return`): use the smallest node around it
        let cover;
        const w2 = (n) => {
          if (n.getStart(sf) <= d.start && d.start + d.length <= n.getEnd()) { cover = n; ts.forEachChild(n, w2); }
        };
        w2(sf);
        if (cover && ts.isReturnStatement(cover)) e = cover.expression;
      }
      if (!e) { left.push(`${path.relative(root, sf.fileName)}:${sf.getLineAndCharacterOfPosition(d.start).line + 1}`); continue; }
      if (ts.isIdentifier(e) && e.parent && ts.isPropertyAssignment(e.parent) && e.parent.name === e) e = e.parent.initializer;
      else if (ts.isIdentifier(e) && e.parent && ts.isJsxAttribute(e.parent) && e.parent.name === e && e.parent.initializer && ts.isJsxExpression(e.parent.initializer) && e.parent.initializer.expression) e = e.parent.initializer.expression;
      else if (ts.isPropertyAssignment(e)) e = e.initializer;
      else if (ts.isJsxAttribute(e) && e.initializer && ts.isJsxExpression(e.initializer) && e.initializer.expression) e = e.initializer.expression;
      else if (ts.isJsxExpression(e) && e.expression) e = e.expression;
      else if (ts.isShorthandPropertyAssignment(e)) e = e.name;
      else if (ts.isExpressionStatement(e)) e = e.expression;
      else if (ts.isArrayBindingPattern(e) && e.parent && ts.isVariableDeclaration(e.parent) && e.parent.initializer) e = e.parent.initializer;
      if (!e) { left.push(`${path.relative(root, sf.fileName)}:${sf.getLineAndCharacterOfPosition(d.start).line + 1}`); continue; }
      e = strip(e);
      if (ts.isElementAccessExpression(e)) { mark(e); continue; }
      // a property read through an index signature has no symbol: that is an index read too
      if (ts.isPropertyAccessExpression(e) && !checker.getSymbolAtLocation(e.name)) { mark(e); continue; }
      if (ts.isIdentifier(e)) {
        const sym = checker.getSymbolAtLocation(e);
        const decl = sym?.declarations?.[0];
        const init = decl && ts.isVariableDeclaration(decl) && decl.initializer ? strip(decl.initializer) : undefined;
        if (init && decl.getSourceFile() === sf && (ts.isElementAccessExpression(init) || (ts.isPropertyAccessExpression(init) && !checker.getSymbolAtLocation(init.name)))) { mark(init); continue; }
        if (decl && ts.isBindingElement(decl) && ts.isArrayBindingPattern(decl.parent) && ts.isVariableDeclaration(decl.parent.parent)) {
          names.push(`${decl.getSourceFile().fileName}(1,1): error TS18048: '${e.text}' is possibly 'undefined'.`);
          continue;
        }
      }
      // fallback: the flagged expression embeds index reads (spreads, array literals): wrap those
      if (d.length < 400 && !ts.isIdentifier(e)) {
        let any = false;
        const inner = (n) => {
          if (ts.isElementAccessExpression(n) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) { mark(n); any = true; }
          ts.forEachChild(n, inner);
        };
        inner(e);
        if (any) continue;
      }
      left.push(`${path.relative(root, sf.fileName)}:${sf.getLineAndCharacterOfPosition(d.start).line + 1}`);
    }
  }
}

let reads = 0;
for (const [file, nodes] of perFile) {
  if (file.endsWith('src/test/at.ts')) continue;
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // re-find nodes in our own parse by span
  const spans = new Set(nodes.keys());
  const chosen = new Set();
  const walk = (n) => {
    if ((ts.isElementAccessExpression(n) || ts.isPropertyAccessExpression(n)) && spans.has(`${n.getStart(sf)}:${n.getEnd()}`)) chosen.add(n);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  if (!chosen.size) continue;
  let hasLocalAt = false;
  const lw = (n) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === 'at') hasLocalAt = true;
    ts.forEachChild(n, lw);
  };
  lw(sf);
  const NAME = hasLocalAt ? 'itemAt' : 'at';
  const inside = (n, c) => c.getStart(sf) >= n.getStart(sf) && c.getEnd() <= n.getEnd();
  const render = (node) => {
    if (chosen.has(node)) return ts.isPropertyAccessExpression(node) ? `${NAME}(${render(node.expression)}, '${node.name.text}')` : `${NAME}(${render(node.expression)}, ${render(node.argumentExpression)})`;
    let out = '';
    let cursor = node.getStart(sf);
    ts.forEachChild(node, (c) => {
      if (![...chosen].some((x) => inside(c, x))) return;
      out += text.slice(cursor, c.getStart(sf)) + render(c);
      cursor = c.getEnd();
    });
    return out + text.slice(cursor, node.getEnd());
  };
  const tops = [...chosen].filter((c) => ![...chosen].some((o) => o !== c && inside(o, c)));
  let next = text;
  for (const t of tops.sort((a, b) => b.getStart(sf) - a.getStart(sf))) next = next.slice(0, t.getStart(sf)) + render(t) + next.slice(t.getEnd());
  if (!/import\s*\{[^}]*\bat\b[^}]*\}\s*from\s*['"](?:[^'"]*test\/|\.\/)at['"]/.test(next) || (NAME === 'itemAt' && !/at as itemAt/.test(next))) {
    let rel = path.relative(path.dirname(file), path.join(root, 'src/test/at')).replaceAll(path.sep, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const sf2 = ts.createSourceFile(file, next, ts.ScriptTarget.Latest, true);
    const imports = sf2.statements.filter(ts.isImportDeclaration);
    const line = `import { ${NAME === 'at' ? 'at' : 'at as itemAt'} } from '${rel}';`;
    const end = imports.length ? imports[imports.length - 1].getEnd() : 0;
    next = imports.length ? next.slice(0, end) + '\n' + line + next.slice(end) : line + '\n' + next;
  }
  reads += tops.length;
  if (apply) fs.writeFileSync(file, next);
}
fs.writeFileSync(`${outPrefix}.names`, [...new Set(names)].join('\n') + '\n');
fs.writeFileSync(`${outPrefix}.left`, left.join('\n') + '\n');
console.log(`${apply ? 'applied' : 'dry run'}: ${reads} reads in ${perFile.size} files; ${names.length} destructured names; ${left.length} diagnostics left`);
