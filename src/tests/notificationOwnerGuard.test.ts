// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeRepoPath, repoRoot, sourceFiles } from './sourceFileScanner'

// C5 (SEC-9): a notification's text is built only by the privacy owner for its platform, so an
// app that is locked never shows text. Desktop: src/domain/notificationContent.ts decides, and
// the two posters (electron/main.ts, src/components/useNotifications.ts) call it on the same
// statement. iOS: only PoutineNotifyPlugin builds UNMutableNotificationContent, from
// NotificationPrivacyOwner. A new sender builds nothing itself: it names a kind.
const desktopPosters = new Set(['electron/main.ts', 'src/components/useNotifications.ts'])
const iosPoster = 'ios/PoutinePlugins/Sources/PoutinePlugins/PoutineNotifyPlugin.swift'

/** Where a system notification is constructed, outside tests: each hit is the source text from the call on. */
function desktopNotificationSites(source: string): string[] {
  return [...source.matchAll(/\bnew Notification\(/gu)].map((match) => source.slice(match.index, match.index + 240))
}

/** True when the platform's owner shapes the text of a construction at this site. */
function desktopSiteUsesOwner(site: string): boolean {
  return /notificationContent\(|content\.title/u.test(site)
}

async function sources(root: string, extensions: string[]) {
  const files = await sourceFiles(root, { sourceExtensions: new Set(extensions) })
  return files.map(normalizeRepoPath).filter((file) => !/\.test\.tsx?$/u.test(file) && !file.includes('.generated.'))
}

describe('notification owner guard (C5)', () => {
  it('constructs a desktop notification only in the two posters, each through notificationContent', async () => {
    const files = [...await sources('electron', ['.ts']), ...await sources('src', ['.ts', '.tsx'])]
    const offenders: string[] = []
    for (const file of files) {
      const sites = desktopNotificationSites(await readFile(join(repoRoot, file), 'utf8'))
      if (sites.length === 0) continue
      if (!desktopPosters.has(file) || !sites.every(desktopSiteUsesOwner)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('builds iOS notification content only in the plugin, from NotificationPrivacyOwner', async () => {
    const files = await sources('ios', ['.swift'])
    const builders: string[] = []
    for (const file of files) {
      if ((await readFile(join(repoRoot, file), 'utf8')).includes('UNMutableNotificationContent')) builders.push(file)
    }
    expect(builders).toEqual([iosPoster])
    const plugin = await readFile(join(repoRoot, iosPoster), 'utf8')
    expect(plugin).toMatch(/NotificationPrivacyOwner\.shared\.content\(/u)
    expect(plugin).toMatch(/content\.title = shown\.title/u)
    expect(plugin).toMatch(/content\.body = shown\.body/u)
  })
})
