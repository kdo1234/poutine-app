import { useEffect, useState } from 'react'
import { Copy } from 'lucide-react'
import { copyText } from '../app/appShellMiscHelpers'
import { platformMethod } from '../platform/platformApi'
import { TextButton } from './TextButton'
import { StatusLine } from './FormAtoms'

/**
 * Settings ▸ Browser Clipper: the pairing code the Poutine Clipper extension sends with every
 * request (R31 clip-server auth). Main makes it once per profile and keeps it in secure storage;
 * it reaches only this page (its own IPC, read only here: it is a Keychain-encrypted secret), never
 * the clip server's answers.
 */
export function BrowserClipperPairingSettings() {
  const [pairingCode, setPairingCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    const pending = platformMethod('browserClipPairingCode')?.()
    if (pending !== undefined) void (async () => {
      try {
        const { pairingCode: code } = await pending
        if (!cancelled) setPairingCode(code)
      } catch {
        if (!cancelled) setPairingCode('')
      }
    })()
    return () => { cancelled = true }
  }, [])

  const copyPairingCode = async (code: string) => {
    try {
      await copyText(code)
    } catch {
      setCopied(false)
      return
    }
    setCopied(true)
  }

  return (
    <section className="settings-section">
      <div>
        <h2>Browser Clipper</h2>
        <p>The Poutine Clipper extension clips pages into this vault only once it has this device&apos;s pairing code. Paste it into the extension&apos;s options.</p>
      </div>
      <div className="settings-inline-section">
        <h3>Pairing code</h3>
        {pairingCode === null ? <small className="settings-muted">Loading…</small> : null}
        {pairingCode === '' ? <StatusLine error>Secure storage is unavailable, so the clipper can&apos;t be paired.</StatusLine> : null}
        {pairingCode ? (
          <div className="settings-api-key-controls">
            <code aria-label="Clipper pairing code">{pairingCode}</code>
            <TextButton
              icon={<Copy size={14} />}
              onClick={() => void copyPairingCode(pairingCode)}
            >
              {copied ? 'Copied' : 'Copy'}
            </TextButton>
          </div>
        ) : null}
      </div>
    </section>
  )
}
