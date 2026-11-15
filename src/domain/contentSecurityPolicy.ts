/**
 * The one Content-Security-Policy builder for every WebView that runs the
 * app's renderer (SEC-1, SEC-2): the Electron window and the iOS WKWebView.
 *
 * Electron (`electron/rendererCsp.ts`, `electron/appProtocol.ts`): the
 * renderer is `app://poutine/index.html`, so `'self'` is exactly the built
 * renderer directory. The policy is sent twice:
 *   - as a response header on every app:// response
 *     (`rendererContentSecurityPolicy`), built per load so `connect-src` names
 *     only private-network hosts the user has allowed; worker scripts get it from their
 *     own response. In dev, main adds the same header to the Vite dev
 *     server's responses;
 *   - as a `<meta http-equiv>` in index.html (`rendererCspPlugin`, injected by
 *     the renderer build) carrying every directive except `default-src` and
 *     `connect-src`, so the static page is constrained even without the
 *     header. Both policies apply; the header narrows connect.
 *
 * iOS (Capacitor, `capacitor://localhost`): the asset handler sends no
 * headers, so the policy is two metas: the same static meta (built with the
 * mobile platform, which names the app origin next to `'self'`), and the full
 * policy with `connect-src` (a page can't widen a policy, so connect waits for
 * the settings) that `installMobileConnectPolicy`
 * (`src/platform/mobileConnectPolicy.ts`) adds once the app settings are read,
 * before any vault content renders. The kernel worker inherits both: on iOS
 * it starts from a `blob:` bootstrap (`kernelClient.ts`), and a blob worker
 * takes its creator's policies.
 *
 * What the renderer actually loads (survey):
 *   - scripts: the Vite bundle ('self'), Pyodide WebAssembly
 *     ('wasm-unsafe-eval'), the dictation AudioWorklet module and the iOS
 *     kernel worker bootstrap (blob: URLs the renderer creates itself). No
 *     eval/new Function in the bundle.
 *   - styles: bundle CSS plus runtime <style> injection by MDXEditor/Lexical,
 *     CodeMirror and KaTeX ('unsafe-inline').
 *   - images: bundle assets, note images as blob: object URLs and data: URIs.
 *     Remote images never load: chat, Learn, and note markdown render them
 *     as links the user can open, not as `<img src>`.
 *   - fonts: KaTeX fonts from the bundle.
 *   - media: learn audio from the bundle (`learn-audio/…`) and blob: audio.
 *   - workers: the learn kernel worker from the bundle.
 *   - fetch: bundled files ('self'), data:/blob: URLs, on iOS the device index
 *     owner's `poutine-index:` scheme (the read-model client) and the private-network
 *     (LAN, `.local`) origins the user has allowed. No loopback: Ollama and the bundled
 *     MLX server are reached through main (electron/localModelRelay.ts). Keyed provider, tracker
 *     and people-directory calls go through main (desktop) or native code
 *     (iOS: MLX and Hugging Face model downloads, LAN sync, people
 *     directory), so no public host is reachable from the renderer.
 *   - frames: the attachment PDF preview (a blob: URL).
 *   - plugins: only the PDF viewer for that blob: PDF, hence `object-src
 *     blob:` rather than 'none'.
 *
 * Dev (Vite dev server) additionally needs the React-refresh inline preamble
 * and the HMR websocket.
 */
import { compareCodePoints } from './compareCodePoints'
import { connectOrigin } from './connectOrigin'
import { readSetting } from './settings/readSetting'

export type RendererCspMode = 'production' | 'development'
export type RendererCspPlatform = 'desktop' | 'mobile'

/** The iOS WKWebView's app origin (Capacitor's default `iosScheme` + hostname). */
export const MOBILE_APP_ORIGIN = 'capacitor://localhost'

/**
 * The iOS device index owner's scheme (`PoutineIndexSchemeHandler`, READ-6): a web view's
 * read-model client fetches its reads from `poutine-index://index`.
 */
const MOBILE_INDEX_SCHEME_SOURCE = 'poutine-index:'

const productionDirectives: Record<string, string[]> = {
  'default-src': ["'self'"],
  'script-src': ["'self'", "'wasm-unsafe-eval'", 'blob:'],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'font-src': ["'self'", 'data:'],
  'media-src': ["'self'", 'data:', 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'connect-src': ["'self'", 'data:', 'blob:'],
  'frame-src': ["'self'", 'blob:'],
  'object-src': ['blob:'],
  'base-uri': ["'none'"],
  'form-action': ["'none'"],
}

const developmentAdditions: Record<string, string[]> = {
  'script-src': ["'unsafe-inline'"],
  'connect-src': ['ws://127.0.0.1:*', 'ws://localhost:*'],
}

/** Directives the static meta leaves to the header (Electron) or the connect meta (iOS). */
const connectDirectives = new Set(['default-src', 'connect-src'])

export type RendererCspOptions = {
  /** Extra `connect-src` origins (`configuredModelHostOrigins`). */
  connectOrigins?: readonly string[]
  /** Which WebView the policy is for (default desktop). */
  platform?: RendererCspPlatform
}

function policyText(mode: RendererCspMode, options: RendererCspOptions, include: (directive: string) => boolean): string {
  return Object.entries(productionDirectives)
    .filter(([directive]) => include(directive))
    .map(([directive, sources]) => {
      const extra = mode === 'development' ? developmentAdditions[directive] ?? [] : []
      const connect = directive === 'connect-src' ? (options.connectOrigins ?? []) : []
      // iOS: name the app origin next to 'self', so a custom-scheme 'self' and
      // a blob: worker's inherited 'self' both match the bundle.
      const base = options.platform === 'mobile' ? sources.flatMap((source) => (source === "'self'" ? [source, MOBILE_APP_ORIGIN] : [source])) : sources
      const index = options.platform === 'mobile' && directive === 'connect-src' ? [MOBILE_INDEX_SCHEME_SOURCE] : []
      // iOS has no plain-http exception (ATS): its policy names no http: source.
      const all = [...new Set([...base, ...index, ...extra, ...connect])]
      const allowed = options.platform === 'mobile' ? all.filter((source) => !source.startsWith('http:')) : all
      return `${directive} ${allowed.join(' ')}`
    })
    .join('; ')
}

/** The full policy: the app:// response header (and the dev server's). */
export function rendererContentSecurityPolicy(mode: RendererCspMode, options: RendererCspOptions = {}): string {
  return policyText(mode, options, () => true)
}

/** The static `<meta>` policy in index.html: everything but `default-src` / `connect-src`. */
export function rendererMetaContentSecurityPolicy(mode: RendererCspMode, platform: RendererCspPlatform = 'desktop'): string {
  return policyText(mode, { platform }, (directive) => !connectDirectives.has(directive))
}

/**
 * The iOS connect meta: the FULL mobile policy, with `connect-src` naming the LAN model
 * hosts configured at launch. Every policy on a page is enforced on its own, so a
 * second meta carrying only `default-src` would fall back to it for images, workers
 * and frames and block the `data:` / `blob:` sources the static meta allows.
 */
export function mobileConnectContentSecurityPolicy(mode: RendererCspMode, options: Omit<RendererCspOptions, 'platform'> = {}): string {
  return policyText(mode, { ...options, platform: 'mobile' }, () => true)
}

/**
 * Private-network origins (LAN addresses, `.local` names) of every base URL in
 * app settings — a string under a key ending in `baseUrl` (`ollamaBaseUrl`,
 * `selectedModel.baseUrl`, …), found by a depth-limited walk. Loopback is
 * never named (main relays it); a public host is never added, because app settings are
 * renderer-writable and public model APIs are reached through main.
 *
 * These origins are candidates only. `connect-src` uses `grantedConnectOrigins`:
 * a renderer settings save must not add a host the next load connects to (SEC-1).
 */
export function configuredModelHostOrigins(settings: unknown): string[] {
  const origins = new Set<string>()
  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || !value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (typeof child === 'string' && /baseurl$/iu.test(key)) {
        const origin = connectOrigin(child)
        if (origin) origins.add(origin)
      } else {
        visit(child, depth + 1)
      }
    }
  }
  visit(settings, 0)
  return [...origins].sort(compareCodePoints)
}

/** Settings key main writes after the user allows a private-network model host. The renderer cannot patch it. */
export const approvedConnectOriginsKey = 'approvedConnectOrigins'

/** Private-network origins the user has allowed. Anything else in the list is dropped. */
export function approvedConnectOriginList(settings: unknown): string[] {
  return [...readSetting(settings, 'approvedConnectOrigins')]
}

/**
 * `connect-src` hosts: configured private-network base URLs the user has allowed.
 * A base URL alone adds nothing (SEC-1).
 */
export function grantedConnectOrigins(settings: unknown, approved: readonly string[] = approvedConnectOriginList(settings)): string[] {
  const allowed = new Set(approvedConnectOriginList({ [approvedConnectOriginsKey]: [...approved] }))
  return configuredModelHostOrigins(settings).filter((origin) => allowed.has(origin))
}
