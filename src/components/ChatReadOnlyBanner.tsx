import { StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

/** Where the composer was on a chat another device owns: who started it, and Continue to copy it into a chat this device owns. */
export function ChatReadOnlyBanner({ deviceName, onContinue, busy }: { deviceName: string; onContinue: () => void; busy: boolean }) {
  return (
    <div className="chat-read-only-banner">
      <StatusLine>{`Started on ${deviceName}. Any reply appears here after ${deviceName} syncs.`}</StatusLine>
      <TextButton disabled={busy} onClick={onContinue}>Continue on this device</TextButton>
    </div>
  )
}
