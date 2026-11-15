// One-off codemod: drops the one-case LanRepoBackend parameter from the PoutineGitCore tests.
// Usage: node scripts/dev/codemods/drop-lan-repo-backend.mjs [--apply]
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = "swift/PoutineGitCore/Tests/PoutineGitCoreTests";
const rules = [
  [/@Test\(arguments: LanRepoBackend\.allCases, \[false, true\]\)\nfunc (\w+)\(backend: LanRepoBackend, restart: Bool\)/g, "@Test(arguments: [false, true])\nfunc $1(restart: Bool)"],
  [/@Test\(arguments: LanRepoBackend\.allCases\) func (\w+)\(backend: LanRepoBackend\)/g, "@Test func $1()"],
  [/\.initialized\((?:backend|\.productionLibGit2), at:/g, ".initialized(at:"],
  [/LanTestRepo\(\.productionLibGit2, repoPath:/g, "LanTestRepo(repoPath:"],
  [/ownVault\(backend, /g, "ownVault("],
  [/ownVault\(_ backend: LanRepoBackend, _ name/g, "ownVault(_ name"],
  [/, backend: backend\)/g, ")"],
  [/prefix: String, backend: LanRepoBackend\)/g, "prefix: String)"],
];
let changed = 0;
for (const name of readdirSync(dir).filter((n) => n.endsWith(".swift") && n !== "LanTestRepo.swift")) {
  const path = join(dir, name);
  let text = readFileSync(path, "utf8");
  const before = text;
  for (const [re, to] of rules) text = text.replace(re, to);
  if (text !== before) {
    changed += 1;
    console.log(`${name}`);
    if (process.argv.includes("--apply")) writeFileSync(path, text);
  }
}
console.log(`${changed} files`);
