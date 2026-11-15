// Required-reason privacy manifests for the iOS targets and the Mac app (RL4, D6).
// NSPrivacyTracking is false: no analytics (cc-23). UserDefaults CA92.1 is the
// app's own store; 1C8F.1 is only where the target uses an app group.
import { execFileSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { splitLines } from './splitLines.mjs'

export const privacyManifestFiles = [
  { file: 'ios/App/App/App/PrivacyInfo.xcprivacy', sharedAppGroup: true },
  { file: 'ios/ShareExtension/PrivacyInfo.xcprivacy', sharedAppGroup: true },
  { file: 'ios/WatchQuickCapture/PrivacyInfo.xcprivacy', sharedAppGroup: true },
  { file: 'mac/ShareExtension/PrivacyInfo.xcprivacy', sharedAppGroup: true },
  { file: 'mac/Host/PrivacyInfo.xcprivacy', sharedAppGroup: true },
  { file: 'ios/PoutineWidgets/PrivacyInfo.xcprivacy', sharedAppGroup: false },
  { file: 'ios/SafariExtension/PrivacyInfo.xcprivacy', sharedAppGroup: false },
  { file: 'ios/WatchQuickCapture/Widgets/PrivacyInfo.xcprivacy', sharedAppGroup: false },
  { file: 'mac/BluetoothSyncHelper/Sources/PoutineLanSyncHelper/PrivacyInfo.xcprivacy', sharedAppGroup: false },
  { file: 'mac/BluetoothSyncHelper/Support/PrivacyInfo.xcprivacy', sharedAppGroup: false },
]
const commonReasons = [
  ['NSPrivacyAccessedAPICategoryUserDefaults', ['CA92.1']],
  ['NSPrivacyAccessedAPICategoryFileTimestamp', ['C617.1', '3B52.1']],
  ['NSPrivacyAccessedAPICategorySystemBootTime', ['35F9.1']],
  ['NSPrivacyAccessedAPICategoryDiskSpace', ['E174.1', '85F4.1']],
]

function reasonDict(type, reasons) {
  const items = reasons.map((reason) => `\t\t\t\t<string>${reason}</string>`).join('\n')
  return [
    '\t\t<dict>',
    '\t\t\t<key>NSPrivacyAccessedAPIType</key>',
    `\t\t\t<string>${type}</string>`,
    '\t\t\t<key>NSPrivacyAccessedAPITypeReasons</key>',
    '\t\t\t<array>',
    items,
    '\t\t\t</array>',
    '\t\t</dict>',
  ].join('\n')
}

export function privacyManifestXml({ sharedAppGroup = false } = {}) {
  const reasons = commonReasons.map(([type, codes]) => (
    type === 'NSPrivacyAccessedAPICategoryUserDefaults' && sharedAppGroup ? [type, ['CA92.1', '1C8F.1']] : [type, codes]
  ))
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>NSPrivacyTracking</key>',
    '\t<false/>',
    '\t<key>NSPrivacyTrackingDomains</key>',
    '\t<array/>',
    '\t<key>NSPrivacyCollectedDataTypes</key>',
    '\t<array/>',
    '\t<key>NSPrivacyAccessedAPITypes</key>',
    '\t<array>',
    ...reasons.map(([type, codes]) => reasonDict(type, codes)),
    '\t</array>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

export function manifestProblems(xml, { sharedAppGroup = false } = {}) {
  const text = String(xml)
  const problems = []
  if (!/<key>NSPrivacyTracking<\/key>\s*<false\/>/u.test(text)) problems.push('NSPrivacyTracking')
  if (!text.includes('<key>NSPrivacyTrackingDomains</key>')) problems.push('NSPrivacyTrackingDomains')
  if (!text.includes('<key>NSPrivacyCollectedDataTypes</key>')) problems.push('NSPrivacyCollectedDataTypes')
  const expected = privacyManifestXml({ sharedAppGroup })
  for (const [, codes] of commonReasons) {
    for (const code of codes) if (!text.includes(`<string>${code}</string>`)) problems.push(code)
  }
  if (sharedAppGroup && !text.includes('<string>1C8F.1</string>')) problems.push('1C8F.1')
  if (!sharedAppGroup && text.includes('<string>1C8F.1</string>')) problems.push('unexpected 1C8F.1')
  if (text !== expected) problems.push('manifest text')
  return problems
}

export function infoPlistsMissingManifest(plistRels, exists) {
  return plistRels.filter((rel) => rel.endsWith('Info.plist') && !exists(join(dirname(rel), 'PrivacyInfo.xcprivacy')))
}

export function trackedInfoPlists(root) {
  const out = execFileSync(gitBin, ['-C', root, 'ls-files', '*Info.plist'], { encoding: 'utf8' })
  return splitLines(out).map((line) => line.trim()).filter(Boolean)
}

export function repoPrivacyGaps(root, read = (path) => readFileSync(path, 'utf8')) {
  const missing = infoPlistsMissingManifest(trackedInfoPlists(root), (rel) => existsSync(join(root, rel)))
  const drifted = []
  for (const target of privacyManifestFiles) {
    const path = join(root, target.file)
    if (!existsSync(path)) drifted.push(`${target.file} missing`)
    else drifted.push(...manifestProblems(read(path), target).map((problem) => `${target.file} ${problem}`))
  }
  return { missing, drifted }
}

export const exportCompliancePlists = [
  'ios/App/App/App/Info.plist',
  'ios/WatchQuickCapture/Info.plist',
]

const exportComplianceKey = /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/u

/** App and Watch declare no non-exempt encryption. Extensions do not repeat the key. */
export function exportComplianceGaps(root) {
  return exportCompliancePlists.filter((rel) => {
    const path = join(root, rel)
    if (!existsSync(path)) return true
    return !exportComplianceKey.test(readFileSync(path, 'utf8'))
  })
}
