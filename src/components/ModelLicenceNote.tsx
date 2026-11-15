import { onDeviceModelLicenceNote, type OnDeviceModelEntry } from '../domain/onDeviceModels'
import { safeExternalUrl } from '../domain/safeExternalUrl'

/** Beside a model's licence label: a link to the licence text (opens in the system browser) and a CC-BY credit line. Nothing for an open-source licence. */
export function ModelLicenceNote({ entry }: { entry: Pick<OnDeviceModelEntry, 'label' | 'licence'> | undefined }) {
  const note = entry ? onDeviceModelLicenceNote(entry) : null
  const url = note ? safeExternalUrl(note.url) : null
  if (!entry || !note || !url) return null
  return (
    <small className="mlx-model-id on-device-model-licence">
      <a href={url} target="_blank" rel="noopener noreferrer">{entry.licence} text</a>
      {note.attribution ? ` · ${note.attribution}` : ''}
    </small>
  )
}
