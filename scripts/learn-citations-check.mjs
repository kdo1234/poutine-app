#!/usr/bin/env node
// Verifies the [paper] citation in every packs/<pack>/content/concepts/<slug>/concept.md
// against arXiv (for `arxiv`) and Crossref (for `doi`), using a local, committed cache
// so repeat runs are offline. Polite: at most one request/second to each API.
//
// Usage: node scripts/learn-citations-check.mjs [--refresh]
//   --refresh   ignore the cache and re-fetch everything (still rate-limited)

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadJsonCache, saveJsonCache } from "./lib/sortedJsonCache.mjs";
import { foldSearch } from "../src/domain/textFold.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const PACK = join(ROOT, "packs", process.env.LEARN_PACK ?? "ai", "content");
const CONCEPTS_DIR = join(PACK, "concepts");
const CACHE_PATH = join(PACK, ".citation-cache.json");
const USER_AGENT = "poutine-learn-citations-check/1.0 (offline course-content citation checker)";
const REFRESH = process.argv.includes("--refresh");
const RATE_LIMIT_MS = 1100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Minimal TOML frontmatter parsing (mirrors python/learn/check_concept.py's needs) ---
// We only need the [paper] table's string/int/array fields, so a small hand-rolled
// parser is enough and avoids adding a TOML dependency.
function parseFrontmatter(text) {
  const m = text.match(/^\+\+\+\n([\s\S]*?)\n\+\+\+\n/);
  if (!m) throw new Error("missing +++ TOML frontmatter");
  return m[1];
}

function extractPaperTable(toml) {
  const m = toml.match(/\[paper\]\n([\s\S]*?)(?:\n\[|\n\n|$)/);
  if (!m) return null;
  const body = m[1];
  const get = (key) => {
    const re = new RegExp(`^${key}\\s*=\\s*(.+?)\\s*(?:#.*)?$`, "m");
    const line = body.match(re);
    if (!line) return undefined;
    return line[1].trim();
  };
  const unquote = (v) => {
    if (v === undefined) return undefined;
    if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1);
    return v;
  };
  const title = unquote(get("title"));
  const yearRaw = get("year");
  const year = yearRaw !== undefined ? Number.parseInt(yearRaw, 10) : undefined;
  const arxiv = unquote(get("arxiv")) || "";
  const doi = unquote(get("doi")) || "";
  const authorsRaw = get("authors");
  let authors = [];
  if (authorsRaw) {
    const strs = [...authorsRaw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((mm) => mm[1]);
    authors = strs;
  }
  return { title, year, arxiv, doi, authors };
}

// Titles and surnames fold through the text-fold owner (L10N-2), so a title in any script keeps its
// letters ("東京", "Проект") instead of folding to nothing.
function normalizeTitle(t) {
  return foldSearch(t || "");
}

function surname(fullName) {
  const parts = (fullName || "").trim().split(/\s+/);
  return parts[parts.length - 1] || "";
}

export function normalizeSurname(s) {
  return foldSearch(s || "").replace(/[\s\p{N}]+/gu, "");
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json, application/atom+xml, */*" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const contentType = res.headers.get("content-type") || "";
  const text = await res.text();
  if (contentType.includes("json")) return JSON.parse(text);
  return text; // arXiv returns Atom XML
}

// --- arXiv ---
async function fetchArxiv(id, cache) {
  const key = `arxiv:${id}`;
  if (!REFRESH && cache[key]) return cache[key];
  const cleanId = id.replace(/^arXiv:/i, "");
  const url = `http://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`;
  const xml = await fetchJson(url);
  await sleep(RATE_LIMIT_MS);
  const titleMatch = xml.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/);
  const publishedMatch = xml.match(/<entry>[\s\S]*?<published>([\s\S]*?)<\/published>/);
  const authorMatches = [...xml.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim());
  if (!titleMatch) {
    const result = { found: false };
    cache[key] = result;
    return result;
  }
  const result = {
    found: true,
    title: titleMatch[1].replace(/\s+/g, " ").trim(),
    year: publishedMatch ? Number.parseInt(publishedMatch[1].slice(0, 4), 10) : undefined,
    authors: authorMatches,
  };
  cache[key] = result;
  return result;
}

// --- Crossref ---
async function fetchCrossref(doi, cache) {
  const key = `doi:${doi}`;
  if (!REFRESH && cache[key]) return cache[key];
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  let json;
  try {
    json = await fetchJson(url);
  } catch (e) {
    const result = { found: false, error: String(e) };
    cache[key] = result;
    await sleep(RATE_LIMIT_MS);
    return result;
  }
  await sleep(RATE_LIMIT_MS);
  const msg = json.message;
  if (!msg) {
    const result = { found: false };
    cache[key] = result;
    return result;
  }
  const issued = msg.issued?.["date-parts"]?.[0]?.[0];
  const result = {
    found: true,
    title: (msg.title || [])[0] || "",
    year: issued,
    authors: (msg.author || []).map((a) => `${a.given || ""} ${a.family || ""}`.trim()),
  };
  cache[key] = result;
  return result;
}

export function titlesMatch(a, b) {
  // Some old journals (esp. Philosophical Transactions) prefix titles with a
  // roman-numeral article marker ("VII. On a method..."); strip a leading
  // all-caps roman numeral + period before normalizing.
  const stripPrefix = (t) => (t || "").replace(/^\s*[IVXLCM]{1,6}\.\s*/, "");
  const na = normalizeTitle(stripPrefix(a));
  const nb = normalizeTitle(stripPrefix(b));
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) return true;
  // Tolerate small wording/scan differences (missing "in", stray word, etc.)
  // via a word-overlap ratio against the shorter title.
  const wa = new Set(na.split(" ").filter(Boolean));
  const wb = new Set(nb.split(" ").filter(Boolean));
  const shorter = wa.size < wb.size ? wa : wb;
  let shared = 0;
  for (const w of shorter) if (wa.has(w) && wb.has(w)) shared++;
  return shorter.size > 0 && shared / shorter.size >= 0.85;
}

async function main() {
  const cache = loadJsonCache(CACHE_PATH);
  const slugs = readdirSync(CONCEPTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((left, right) => (String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0));

  const problems = [];
  const checks = [];

  for (const slug of slugs) {
    const path = join(CONCEPTS_DIR, slug, "concept.md");
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    let toml;
    try {
      toml = parseFrontmatter(text);
    } catch (e) {
      problems.push(`${slug}: ${e.message}`);
      continue;
    }
    const paper = extractPaperTable(toml);
    if (!paper) {
      // PLAN.md §21: a product without a paper cites its official docs as [source]; the link checker loads it.
      if (/^\[source\]$/m.test(toml)) continue;
      problems.push(`${slug}: no [paper] or [source] table found`);
      continue;
    }
    if (paper.arxiv) checks.push({ slug, kind: "arxiv", id: paper.arxiv, paper });
    if (paper.doi) checks.push({ slug, kind: "doi", id: paper.doi, paper });
  }

  await runChecks(checks, cache, problems);
}

async function runChecks(checks, cache, problems) {
  for (const check of checks) {
    const { slug, kind, id, paper } = check;
    let remote;
    try {
      remote = kind === "arxiv" ? await fetchArxiv(id, cache) : await fetchCrossref(id, cache);
    } catch (e) {
      problems.push(`${slug}: ${kind}:${id} lookup failed: ${e.message}`);
      continue;
    }
    if (!remote.found) {
      problems.push(`${slug}: ${kind}:${id} could not be resolved`);
      continue;
    }
    const issues = [];
    if (!titlesMatch(paper.title, remote.title)) {
      issues.push(`title mismatch: concept="${paper.title}" ${kind}="${remote.title}"`);
    }
    if (paper.authors.length && remote.authors?.length) {
      const wantSurname = normalizeSurname(surname(paper.authors[0]));
      const gotSurnames = remote.authors.map((a) => normalizeSurname(surname(a)));
      if (wantSurname && !gotSurnames.includes(wantSurname)) {
        issues.push(`first-author surname mismatch: concept="${paper.authors[0]}" ${kind} authors=[${remote.authors.join(", ")}]`);
      }
    }
    if (paper.year && remote.year && Math.abs(paper.year - remote.year) > 1) {
      issues.push(`year mismatch: concept=${paper.year} ${kind}=${remote.year}`);
    }
    if (issues.length) {
      problems.push(`${slug}: ${kind}:${id}\n    - ${issues.join("\n    - ")}`);
    }
  }

  saveJsonCache(CACHE_PATH, cache);

  if (problems.length) {
    console.error(`learn:citations:check FAILED (${problems.length} problem(s)):\n`);
    for (const p of problems) console.error(" - " + p);
    process.exit(1);
  }
  console.log(`learn:citations:check OK (${checks.length} citation(s) verified against arXiv/Crossref)`);
}

if (import.meta.main) {
  main().catch((e) => {
    console.error("learn:citations:check crashed:", e);
    process.exit(1);
  });
}

