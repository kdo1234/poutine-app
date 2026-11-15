// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './sourceFileScanner'
import { parsePoutineNavigationLink, poutineLinksHandledElsewhere } from '../domain/poutineNavigationLinks'
import { at } from '../test/at';

// Q1 shipped App Shortcuts that open the app to a place ("Today's Tasks",
// "Urgent Tasks") by opening a poutine:// URL — but nothing on the web layer
// understood that URL, so the shortcut did nothing (LINKS). This guard scans
// the same Swift sources for every poutine:// link literal an App Shortcut or
// capture intent can open and fails if one isn't handled: either parsed by
// parsePoutineNavigationLink (the one owner of link parsing, see
// src/domain/poutineNavigationLinks.ts) or explicitly allowlisted as owned by
// the native capture surfaces. A future shortcut that opens a new, unhandled
// poutine:// link fails this test instead of silently doing nothing on a phone.
const scannedPaths = [
  'ios/App/App/App/AppShortcuts.swift',
  'ios/CaptureIntents/CaptureIntents.swift',
  'ios/App/App/App/CaptureAppIntegration.swift',
]

async function read(path: string) {
  return readFile(join(repoRoot, path), 'utf8')
}

function poutineLinkLiterals(source: string): string[] {
  return [...source.matchAll(/"(poutine:\/\/[^"]+)"/gu)].map((match) => at(match, 1))
}

describe('every poutine:// App Shortcut / capture-intent link maps to a handled route', () => {
  it('still finds the Today Tasks and Urgent Tasks shortcut links (guards against a rewrite silently dropping them)', async () => {
    const source = await read('ios/App/App/App/AppShortcuts.swift')
    expect(poutineLinkLiterals(source)).toEqual(
      expect.arrayContaining(['poutine://tasks?filter=today', 'poutine://tasks?filter=urgent']),
    )
  })

  it('parses or explicitly allowlists every poutine:// link the App Shortcuts / capture intents can open', async () => {
    const unhandled: string[] = []
    for (const path of scannedPaths) {
      const source = await read(path)
      for (const url of poutineLinkLiterals(source)) {
        const target = parsePoutineNavigationLink(url)
        const host = new URL(url).hostname
        const handled = target.type !== 'unknown' || poutineLinksHandledElsewhere.has(host)
        if (!handled) unhandled.push(`${url} (${path})`)
      }
    }
    expect(unhandled).toEqual([])
  })
})
