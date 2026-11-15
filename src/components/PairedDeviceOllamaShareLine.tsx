import { useOllamaShareState } from '../app/useOllamaShareState'
import { StatusLine } from './FormAtoms'

/** A paired device's row on the Mac: whether this Mac shares its Ollama models with it (F13, L318). The switch lives in Settings → Share Ollama. */
export function PairedDeviceOllamaShareLine() {
  const sharing = useOllamaShareState().kind === 'on'
  return <StatusLine className="sync-device-row-ollama" role="status">{sharing ? "Sharing this Mac's Ollama models with this device." : "Not sharing this Mac's Ollama models."}</StatusLine>
}
