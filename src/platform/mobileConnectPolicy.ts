/**
 * iOS: the renderer CSP's `connect-src` (SEC-1, SEC-2).
 *
 * Capacitor's asset handler sends no response headers, so the iOS WebView
 * can't get the policy the way Electron does (a header built per load). The
 * static meta in index.html (vite.mobile.config.ts) carries every other
 * directive; this module adds the full policy, with `connect-src`, as a second
 * meta once the app settings are read (each policy is enforced on its own, so
 * it can't be a `default-src` + `connect-src` fragment), naming loopback and the LAN model hosts configured
 * then, and only when that host is in `approved` (SEC-1). A page can add
 * policies but never relax one, so the first install wins: a LAN host allowed
 * later is reachable after the app restarts, as on desktop after a window reload.
 */
import { grantedConnectOrigins, mobileConnectContentSecurityPolicy, type RendererCspMode } from '../domain/contentSecurityPolicy'

const markerAttribute = 'data-poutine-connect-policy'

/** Adds the connect policy meta once; returns false when it was already installed. */
export function installMobileConnectPolicy(settings: unknown, doc: Document = document, mode: RendererCspMode = import.meta.env.DEV ? 'development' : 'production', approved: readonly string[] = []): boolean {
  if (doc.head.querySelector(`meta[${markerAttribute}]`)) return false
  const meta = doc.createElement('meta')
  meta.httpEquiv = 'Content-Security-Policy'
  meta.content = mobileConnectContentSecurityPolicy(mode, { connectOrigins: grantedConnectOrigins(settings, approved) })
  meta.setAttribute(markerAttribute, '')
  doc.head.appendChild(meta)
  return true
}
