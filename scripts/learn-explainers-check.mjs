#!/usr/bin/env node
// Checks every [[explainers]] link (PLAN.md §20) and [source] link (§21) in the built Learn pack: each URL must load
// (2xx after redirects), and a YouTube link must name a video that exists (checked through
// YouTube's oEmbed endpoint, which also gives the real title). Results are cached in a local,
// committed file so repeat runs are offline; entries older than 30 days are re-checked.
//
// Usage: node scripts/learn-explainers-check.mjs [--refresh]
//   --refresh   ignore the cache and re-fetch everything
//
// A site that refuses scripted requests (401/403/429) is reported as a warning, not a failure:
// the link was verified by hand when it was added, and the site just blocks bots.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadJsonCache, saveJsonCache } from "./lib/sortedJsonCache.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const PACK_JSON = join(ROOT, "src/learn/pack/learnPack.generated.json");
const CACHE_PATH = join(ROOT, "packs", process.env.LEARN_PACK ?? "ai", "content", ".explainer-cache.json");
const REFRESH = process.argv.includes("--refresh");
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 6;
// Sites disagree on which requests they refuse (some reject a browser-like agent, others a bare one),
// so a link that fails with the first agent is retried with the second.
const USER_AGENTS = [
  "poutine-learn-explainers-check/1.0 (course-content link checker)",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
];
const BLOCKED = new Set([401, 403, 429, 999]);

function youtubeId(url) {
  const u = new URL(url);
  if (u.hostname === "youtu.be") return u.pathname.slice(1) || null;
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;
  if (u.pathname === "/watch") return u.searchParams.get("v");
  if (u.pathname.startsWith("/playlist")) return null;
  const match = u.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
  return match ? match[1] : null;
}

async function fetchStatus(url) {
  let failure
  for (const userAgent of USER_AGENTS) {
    const attempt = await fetchOnce(url, userAgent)
    if (attempt.status >= 200 && attempt.status < 300) return attempt
    failure = attempt
  }
  const failed = failure ?? { status: 0, error: 'no response' }
  return { status: failed.status, error: failed.error }
}

async function fetchOnce(url, userAgent) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { redirect: "follow", signal: controller.signal, headers: { "user-agent": userAgent, accept: "text/html,application/json;q=0.9,*/*;q=0.8" } });
    // best-effort: cancelling a response body that has already closed
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status };
  } catch (error) {
    return { status: 0, error: String(error?.cause?.code ?? error?.name ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

async function check(url) {
  const id = youtubeId(url);
  if (id) {
    const oembed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(oembed, { signal: controller.signal, headers: { "user-agent": USER_AGENTS[0] } });
      if (response.ok) {
        const body = await response.json();
        return { status: 200, title: body.title, channel: body.author_name };
      }
      return { status: response.status };
    } catch (error) {
      return { status: 0, error: String(error?.cause?.code ?? error?.name ?? error) };
    } finally {
      clearTimeout(timer);
    }
  }
  return fetchStatus(url);
}

async function main() {
  const pack = JSON.parse(readFileSync(PACK_JSON, "utf8"));
  const links = [];
  for (const concept of pack.concepts) {
    for (const entry of concept.explainers ?? []) links.push({ page: concept.id, ...entry });
    // PLAN.md §21: a page that cites docs instead of a paper has its [source] link checked here too.
    if (concept.source?.url) links.push({ page: concept.id, url: concept.source.url });
  }
  const cache = REFRESH ? {} : loadJsonCache(CACHE_PATH);
  const now = Date.now();
  const todo = [...new Set(links.map((link) => link.url))].filter((url) => {
    const hit = cache[url];
    return !hit || hit.status !== 200 || now - Date.parse(hit.checkedAt) > MAX_AGE_MS;
  });

  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const url = todo[next++];
      cache[url] = { ...(await check(url)), checkedAt: new Date().toISOString() };
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveJsonCache(CACHE_PATH, cache);

  let failed = 0;
  let warned = 0;
  for (const link of links) {
    const result = cache[link.url];
    if (result.status >= 200 && result.status < 300) continue;
    if (BLOCKED.has(result.status)) {
      warned++;
      console.warn(`warn  ${link.page}: ${link.url} → ${result.status} (site blocks scripted requests)`);
      continue;
    }
    failed++;
    console.error(`FAIL  ${link.page}: ${link.url} → ${result.status || result.error}`);
  }
  const pages = pack.concepts.filter((concept) => (concept.explainers ?? []).length > 0).length;
  const summary = `${links.length} explainer link(s) on ${pages} page(s): ${links.length - failed - warned} ok, ${warned} blocked by the site, ${failed} failed`;
  if (failed > 0) {
    console.error(`learn:explainers:check FAILED — ${summary}`);
    process.exit(1);
  }
  console.log(`learn:explainers:check OK — ${summary}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
