/**
 * The iOS app's Info.plist keys that would let the Files app (or another app) edit the vault in
 * place. Only Poutine writes the vault (STORE-9): an edit made outside it is never indexed or
 * committed, so the app must not offer its Documents folder for editing. Both keys are kept
 * `false` here, whatever wrote the plist (scripts/patch-ios-config.mjs runs this after
 * `cap sync ios`).
 */
export const vaultFileSharingKeys = ['UIFileSharingEnabled', 'LSSupportsOpeningDocumentsInPlace']

/** `plist` (Info.plist XML) with every vault file-sharing key set to `<false/>`, added when missing. */
export function withoutVaultFileSharing(plist) {
  let text = plist
  for (const key of vaultFileSharingKeys) {
    const entry = new RegExp(`(<key>${key}</key>\\s*)<(?:true|false)\\s*/>`, 'u')
    if (entry.test(text)) {
      text = text.replace(entry, '$1<false/>')
    } else {
      const close = text.lastIndexOf('</dict>')
      if (close < 0) throw new Error('Info.plist has no top-level <dict>.')
      text = `${text.slice(0, close)}\t<key>${key}</key>\n\t<false/>\n${text.slice(close)}`
    }
  }
  return text
}
