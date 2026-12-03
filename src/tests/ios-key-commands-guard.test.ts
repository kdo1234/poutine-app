// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { iosMenus, iosMenusExcluded } from '../menu/iosMenus.gen'
import { poutineCommandDefinitions } from '../app/commandDefinitions'
import { iosHardwareKeyCommands } from '../platform/iosKeyCommands'
import { tabNumberCommandIds } from '../app/workspaceTabGroups'
import { repoRoot } from './sourceFileScanner'
import { swiftWithoutComments } from './swiftSourceText'

// The iOS app target has no SwiftPM test target, so this guard reads the
// generated hardware-key table (HardwareKeyCommands.generated.swift, from the shortcuts registry) and requires it to be the desktop commands.
const bridgeViewController = swiftWithoutComments(readFileSync(join(repoRoot, 'ios/App/App/App/PoutineBridgeViewController.swift'), 'utf8'))
const nativeBridge = readFileSync(join(repoRoot, 'src/platform/iosNativeBridge.ts'), 'utf8')
const appDelegate = swiftWithoutComments(readFileSync(join(repoRoot, 'ios/App/App/App/AppDelegate.swift'), 'utf8'))
const generatedKeys = readFileSync(join(repoRoot, 'ios/App/App/App/HardwareKeyCommands.generated.swift'), 'utf8')

function swiftFlags(text: string) {
  return {
    command: text.includes('.command'),
    shift: text.includes('.shift'),
    alt: text.includes('.alternate') || text.includes('.option'),
  }
}

describe('iOS hardware key commands match the desktop command ids', () => {
  it('lists the same ids, keys, modifiers, and labels as iosHardwareKeyCommands', () => {
    const found = [...generatedKeys.matchAll(/HardwareKeyCommand\(commandId: "([^"]+)", title: "([^"]+)", input: "([^"]+)", modifiers: \[([^\]]*)\]\)/g)]
    const expected = iosHardwareKeyCommands(poutineCommandDefinitions)
    expect(found.map((match) => match[1])).toEqual(expected.map((command) => command.id))
    found.forEach((match, index) => {
      const command = expected[index]
      expect(match[2]).toBe(command?.label)
      expect(match[3]?.replace(/\\(.)/g, '$1')).toBe(command?.key)
      expect(swiftFlags(match[4] ?? '')).toEqual({ command: command?.command, shift: command?.shift, alt: command?.alt })
    })
  })

  it('has the menu bar build from the generated menus, and no second key table in AppDelegate', () => {
    expect(appDelegate).not.toMatch(/HardwareKeyCommand\(commandId:/)
    expect(bridgeViewController).toContain('hardwareKeyMenus')
    const menuTitles = [...generatedKeys.matchAll(/HardwareKeyMenu\(title: "([^"]+)"/g)].map((match) => match[1])
    expect(menuTitles).toEqual(iosMenus.map((menu) => menu.title))
  })

  it('builds the menu bar in the app delegate with each key command carrying its command id', () => {
    expect(appDelegate).toMatch(/override func buildMenu[\s\S]*?builder\.system == \.main[\s\S]*?HardwareKeyMainMenu\.build\(with: builder\)/)
    // The web view is never asked for the main menu: a build there shows nothing.
    const webViewBuildMenu = /class PoutineWebView\b[\s\S]*?override func buildMenu[\s\S]*$/.exec(bridgeViewController)?.[0] ?? ''
    expect(webViewBuildMenu, 'PoutineWebView.buildMenu was not found, so the next check would test nothing').not.toBe('')
    expect(webViewBuildMenu).not.toContain('.main')
    // One action serves all commands, so without a property list UIKit rejects them as duplicates.
    expect(bridgeViewController).toMatch(/UIKeyCommand\(title: title, action: #selector\(PoutineWebView\.dispatchHardwareKeyCommand\(_:\)\)[^\n]*propertyList: commandId\)/)
    expect(bridgeViewController).toContain('sender.propertyList as? String')
    const ids = [...generatedKeys.matchAll(/HardwareKeyCommand\(commandId: "([^"]+)"/g)].map((match) => match[1])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('has every desktop menu command in the iPad menu bar or listed as excluded with a reason', () => {
    const desktopMenu = readFileSync(join(repoRoot, 'electron/applicationMenu.ts'), 'utf8')
    const desktopIds = new Set<string>([...[...desktopMenu.matchAll(/command\('([A-Za-z0-9.]+)'\)/g)].map((match) => match[1] ?? ''), ...tabNumberCommandIds])
    const listed = new Set<string>(iosMenus.flatMap((menu) => menu.items.map((item) => item.id)))
    const excluded = new Set(Object.keys(iosMenusExcluded))
    expect([...desktopIds].filter((id) => !listed.has(id) && !excluded.has(id))).toEqual([])
    expect([...excluded].filter((id) => !desktopIds.has(id) || listed.has(id))).toEqual([])
    expect(Object.values(iosMenusExcluded).every((reason) => reason.length > 0)).toBe(true)
  })

  it('does not advertise Save or the old synthetic command names', () => {
    expect(appDelegate).not.toMatch(/title: "Save"/)
    expect(appDelegate).not.toMatch(/dispatchKeyCommand\("(save|newTask|newNote|search)"\)/)
  })

  it('keeps the edit menu\'s Search Vault command name the same in the web view and in the page', () => {
    const swiftName = /selectionSearchCommand = "([^"]+)"/.exec(bridgeViewController)?.[1]
    expect(swiftName).toBe('searchVaultSelection')
    expect(nativeBridge).toContain(`command === '${swiftName}'`)
  })
})
