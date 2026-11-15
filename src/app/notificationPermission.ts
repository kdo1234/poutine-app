import { publishPermissionDenied, resolvePermissionDenied } from './appNoticeStore'
import { requestWebNotificationPermission } from '../platform/permissionRequests'
import { platformApi } from '../platform/platformApi'

/**
 * Asks for system notifications and returns whether they may show. Call it from a user gesture
 * (enabling notifications), never from a background completion. A denial shows the permission
 * owner's notice (Open Settings) until a later ask is granted (Z13).
 */
export async function requestNotificationPermission(): Promise<boolean> {
  const api = platformApi()
  const granted = api?.requestNotificationPermission
    ? (await api.requestNotificationPermission()).granted
    : await requestWebNotificationPermission()
  if (granted) resolvePermissionDenied('notifications')
  else publishPermissionDenied('notifications')
  return granted
}
