#!/usr/bin/env node
// Lists the slowest unit-test files from a vitest --reporter=json result (the gate retains one per run).
// Usage: node scripts/dev/slow-tests.mjs [<vitest.json>] [--top N]   (default: newest whole-suite gate run)
import fs from 'node:fs';
import path from 'node:path';
import { gateLogRoot } from '../lib/gateLogRoot.mjs';

export function fileSeconds(json, root = process.cwd()) {
  return (json.testResults ?? [])
    .map((r) => {
      const tests = r.assertionResults ?? [];
      const dur = tests.reduce((s, t) => s + (t.duration ?? 0), 0);
      const wall = r.endTime && r.startTime ? r.endTime - r.startTime : dur;
      return { file: path.relative(root, r.name).replace(/^(?:\.\.\/)+(?:[^/]+\/)?gate-wt\/[^/]+\//, ""), seconds: Math.max(wall, dur) / 1000, tests: tests.length };
    })
    .sort((a, b) => b.seconds - a.seconds);
}

export function newestFullRun(base = gateLogRoot()) {
  const dirs = fs.existsSync(base) ? fs.readdirSync(base) : [];
  const full = dirs
    .map((d) => path.join(base, d))
    .filter((d) => fs.existsSync(path.join(d, 'vitest.json')) && /whole vitest suite/.test(fs.existsSync(path.join(d, 'mode.txt')) ? fs.readFileSync(path.join(d, 'mode.txt'), 'utf8') : ''))
    .sort((a, b) => fs.statSync(path.join(b, 'vitest.json')).mtimeMs - fs.statSync(path.join(a, 'vitest.json')).mtimeMs);
  return full[0] ? path.join(full[0], 'vitest.json') : null;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const topIdx = args.indexOf('--top');
  const top = topIdx >= 0 ? Number(args.splice(topIdx, 2)[1]) : 25;
  const file = args[0] ?? newestFullRun();
  if (!file) { console.error('no retained whole-suite vitest.json'); process.exit(1); }
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = fileSeconds(json);
  const total = rows.reduce((s, r) => s + r.seconds, 0);
  console.log(`${file}\nfiles ${rows.length}, summed seconds ${total.toFixed(0)}`);
  for (const r of rows.slice(0, top)) console.log(`${r.seconds.toFixed(1).padStart(7)}  ${String(r.tests).padStart(4)}  ${r.file}`);
}
