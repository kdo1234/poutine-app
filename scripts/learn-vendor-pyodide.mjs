#!/usr/bin/env node
// Slice S1 (Pyodide spike) — vendors a pinned Pyodide release + numpy wheel for
// fully-offline use. Downloads from the official jsDelivr Pyodide CDN mirror
// (same bytes as the GitHub release "full" tarball, served per-file).
// Idempotent: skips a file already on disk when its sha256 matches the pin.
//
// Core runtime pins: learn-vendor-pyodide.sha256.json, for PYODIDE_VERSION.
// Each fetch aborts after FETCH_TIMEOUT_MS. A file whose sha256 does not match
// its pin is deleted, so a bad download cannot stay a cache hit.
//
// Usage: node scripts/learn-vendor-pyodide.mjs
//
// NOTE: this is spike tooling for the offline-notebook investigation
// (docs/archive/learn-pyodide-spike.md). It does not touch any existing app code.

import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(REPO_ROOT, "public", "pyodide");
const HASHES_PATH = path.join(__dirname, "learn-vendor-pyodide.sha256.json");

// Pinned Pyodide version. Update deliberately, with a new pin file, then re-run.
export const PYODIDE_VERSION = "314.0.7";
// POUTINE_PYODIDE_CDN replaces https://cdn.jsdelivr.net (an Artifactory cache; docs/artifactory.md). The pinned hashes still apply.
const CDN = (process.env.POUTINE_PYODIDE_CDN || "https://cdn.jsdelivr.net").replace(/\/+$/, "");
export const BASE_URL = `${CDN}/pyodide/v${PYODIDE_VERSION}/full`;

// Bound for one core-file fetch. A stalled CDN must fail dev and mobile builds.
export const FETCH_TIMEOUT_MS = 60_000;

// Core runtime files needed to boot Pyodide + run pure Python.
// As of this Pyodide version, pyodide.mjs dynamically imports
// "pyodide.asm.mjs" (an ES module glue file) rather than a classic
// "pyodide.asm.js" — confirmed by grepping the fetched pyodide.mjs. We fetch
// both spellings defensively since this varies across Pyodide versions.
export const CORE_FILES = [
  "pyodide.mjs",
  "pyodide.js",
  "pyodide.asm.wasm",
  "pyodide.asm.mjs",
  "python_stdlib.zip",
  "pyodide-lock.json",
];
const OPTIONAL_CORE_FILES = ["pyodide.asm.js"];

const SHA256_HEX = /^[a-f0-9]{64}$/;

async function fileExists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    // best-effort: a vendored file that cannot be stated is missing
    return false;
  }
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function aborted(err) {
  return err?.name === "TimeoutError" || err?.name === "AbortError";
}

function pinFor(hashes, name) {
  const hash = hashes.files?.[name];
  if (typeof hash !== "string" || !SHA256_HEX.test(hash)) {
    throw new Error(`missing sha256 pin for ${name}`);
  }
  return hash;
}

/**
 * @param {string} [filePath]
 * @returns {Promise<{ version: string, files: Record<string, string> }>}
 */
export async function readPinnedHashes(filePath = HASHES_PATH) {
  /** @type {{ version: string, files: Record<string, string> }} */
  const parsed = JSON.parse(await readFile(filePath, "utf8"));
  if (parsed.version !== PYODIDE_VERSION) {
    throw new Error(
      `pinned Pyodide version ${parsed.version} does not match ${PYODIDE_VERSION}`,
    );
  }
  for (const name of CORE_FILES) pinFor(parsed, name);
  return parsed;
}

/**
 * GET `url` and return the body. Aborts after `timeoutMs`.
 */
export async function download(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) {
      throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
    }
    return Buffer.from(await res.arrayBuffer());
  } catch (err) {
    if (aborted(err)) {
      throw new Error(`GET ${url} aborted after ${timeoutMs}ms`, { cause: err });
    }
    throw err;
  }
}

/**
 * Downloads `url` to `destPath` unless a file already exists there matching
 * `expectedSha256`. A mismatch deletes the file before (and, if a bad body
 * arrives, instead of) writing, so the bad bytes are not a later cache hit.
 * Returns { path, bytes, skipped, sha256 }.
 */
export async function fetchIfNeeded(url, destPath, expectedSha256, options = {}) {
  if (typeof expectedSha256 !== "string" || !SHA256_HEX.test(expectedSha256)) {
    throw new Error(`sha256 pin required for ${path.basename(destPath)}`);
  }
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;

  if (await fileExists(destPath)) {
    const existing = await readFile(destPath);
    const existingHash = sha256Hex(existing);
    if (existingHash === expectedSha256) {
      return {
        path: destPath,
        bytes: existing.length,
        skipped: true,
        sha256: existingHash,
      };
    }
    await unlink(destPath);
    console.warn(
      `  hash mismatch for existing ${path.basename(destPath)}, removed`,
    );
  }

  const buf = await download(url, timeoutMs);
  const hash = sha256Hex(buf);
  if (hash !== expectedSha256) {
    if (await fileExists(destPath)) await unlink(destPath);
    throw new Error(
      `sha256 mismatch for ${url}\n  expected ${expectedSha256}\n  got      ${hash}`,
    );
  }
  await mkdir(path.dirname(destPath), { recursive: true });
  await writeFile(destPath, buf);
  return { path: destPath, bytes: buf.length, skipped: false, sha256: hash };
}

async function skipMissingOptional(name, baseUrl, outDir, timeoutMs) {
  const url = `${baseUrl}/${name}`;
  const dest = path.join(outDir, name);
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (aborted(err)) {
      throw new Error(`GET ${url} aborted after ${timeoutMs}ms`, { cause: err });
    }
    throw err;
  }
  if (res.status === 404) {
    await res.arrayBuffer();
    if (await fileExists(dest)) await unlink(dest);
    console.log(`  (optional file ${name} not present in this release)`);
    return;
  }
  await res.arrayBuffer();
  throw new Error(
    `optional file ${name} is in this release but has no sha256 pin (${res.status})`,
  );
}

export async function vendorPyodide(options = {}) {
  const version = options.version ?? PYODIDE_VERSION;
  const baseUrl = options.baseUrl ?? BASE_URL;
  const outDir = options.outDir ?? OUT_DIR;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const hashes = options.hashes ?? (await readPinnedHashes());
  if (hashes.version !== version) {
    throw new Error(
      `Pyodide pin ${hashes.version} does not match script version ${version}`,
    );
  }
  for (const name of CORE_FILES) pinFor(hashes, name);

  console.log(`Vendoring Pyodide v${version} -> ${outDir}`);
  await mkdir(outDir, { recursive: true });

  const results = [];
  const fetchOptions = { timeoutMs };

  // 1. pyodide-lock.json first — it tells us the numpy wheel filename + hash.
  // The lock file's own bytes are checked against the repo pin before use.
  const lockDest = path.join(outDir, "pyodide-lock.json");
  const lockResult = await fetchIfNeeded(
    `${baseUrl}/pyodide-lock.json`,
    lockDest,
    pinFor(hashes, "pyodide-lock.json"),
    fetchOptions,
  );
  console.log(
    `  ${lockResult.skipped ? "cached" : "fetched"}  pyodide-lock.json  (${lockResult.bytes} bytes)`,
  );
  results.push({ name: "pyodide-lock.json", ...lockResult });

  const lock = JSON.parse(await readFile(lockDest, "utf8"));
  const numpyEntry = lock.packages?.numpy;
  if (!numpyEntry) {
    throw new Error("numpy not found in pyodide-lock.json packages");
  }

  // 2. Core runtime files, each checked against the repo pin.
  for (const name of CORE_FILES) {
    if (name === "pyodide-lock.json") continue;
    const dest = path.join(outDir, name);
    const r = await fetchIfNeeded(
      `${baseUrl}/${name}`,
      dest,
      pinFor(hashes, name),
      fetchOptions,
    );
    console.log(
      `  ${r.skipped ? "cached" : "fetched"}  ${name}  (${(r.bytes / 1e6).toFixed(2)} MB)`,
    );
    results.push({ name, ...r });
  }

  for (const name of OPTIONAL_CORE_FILES) {
    const pin = hashes.files?.[name];
    if (typeof pin !== "string") {
      await skipMissingOptional(name, baseUrl, outDir, timeoutMs);
      continue;
    }
    try {
      const dest = path.join(outDir, name);
      const r = await fetchIfNeeded(
        `${baseUrl}/${name}`,
        dest,
        pin,
        fetchOptions,
      );
      console.log(
        `  ${r.skipped ? "cached" : "fetched"}  ${name}  (${(r.bytes / 1e6).toFixed(2)} MB) [optional]`,
      );
      results.push({ name, ...r });
    } catch (err) {
      if (String(err.message).includes("-> 404")) {
        console.log(
          `  (optional file ${name} not present in this release: ${err.message})`,
        );
        continue;
      }
      throw err;
    }
  }

  // 3. numpy wheel, sha256-verified against the pinned pyodide-lock.json.
  const wheelName = numpyEntry.file_name;
  const wheelDest = path.join(outDir, wheelName);
  const wheelResult = await fetchIfNeeded(
    `${baseUrl}/${wheelName}`,
    wheelDest,
    numpyEntry.sha256,
    fetchOptions,
  );
  console.log(
    `  ${wheelResult.skipped ? "cached" : "fetched"}  ${wheelName}  (${(wheelResult.bytes / 1e6).toFixed(2)} MB) [sha256 verified]`,
  );
  results.push({ name: wheelName, ...wheelResult });

  const totalBytes = results.reduce((sum, r) => sum + r.bytes, 0);
  console.log(
    `\nDone. ${results.length} files, total ${(totalBytes / 1e6).toFixed(2)} MB in ${outDir}`,
  );
  console.log(
    "Core runtime files were checked against learn-vendor-pyodide.sha256.json.",
  );
  return results;
}

function launchedAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (launchedAsCli()) {
  vendorPyodide().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
