/**
 * Ids and the device tag for `learnday` objects. The tag comes from this device's id: it only has
 * to keep one device's daily file apart from another's.
 */
import { localRoutineDeviceId } from '../../services/routineDeviceId'
import type { DayCounts } from './activityLog'
import { asciiIdPart } from '../../domain/ids'

export type LearndayCounts = DayCounts

/**
 * `learnday_<yyyymmdd><device>`: canonical object ids allow only lowercase letters and digits after
 * the kind prefix (the id rule in kinds/learnday.kind.toml), so the date's dashes are dropped.
 */
export function learndayIdFor(date: string, device: string): string {
  return `learnday_${date.replace(/-/g, '')}${asciiIdPart(device, '')}`
}

/** This device's tag inside learnday ids: 8 characters of the device's own id (the scheduler's
 *  `localRoutineDeviceId`, minted once from `crypto.randomUUID`), so one device keeps one tag. */
export function learnDeviceTag(): string {
  return asciiIdPart(localRoutineDeviceId(), '').slice(-8)
}
