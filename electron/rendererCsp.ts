/**
 * Content-Security-Policy for the app's own renderer (SEC-1, SEC-2): the
 * Vite plugin that puts the static policy meta in index.html. The policy
 * itself, and how Electron and iOS each deliver it, is documented and built
 * in `src/domain/contentSecurityPolicy.ts` (one builder for every WebView).
 */
import type { Plugin } from 'vite'
import { rendererMetaContentSecurityPolicy, type RendererCspMode, type RendererCspPlatform } from '../src/domain/contentSecurityPolicy'

export {
  approvedConnectOriginList,
  approvedConnectOriginsKey,
  configuredModelHostOrigins,
  grantedConnectOrigins,
  mobileConnectContentSecurityPolicy,
  rendererContentSecurityPolicy,
  rendererMetaContentSecurityPolicy,
  type RendererCspMode,
  
  type RendererCspPlatform,
} from '../src/domain/contentSecurityPolicy'

function escapeAttribute(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;')
}

/**
 * Vite plugin: put the renderer's static CSP meta in index.html (dev server and build)
 * right after the charset meta — before any script or stylesheet, and without
 * pushing the charset declaration past the first 1024 bytes. `platform: 'mobile'`
 * (vite.mobile.config.ts) names the iOS app origin next to `'self'`.
 */
export function rendererCspPlugin(options: { platform?: RendererCspPlatform } = {}): Plugin {
  const platform = options.platform ?? 'desktop'
  return {
    name: 'poutine-renderer-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        const mode: RendererCspMode = context.server ? 'development' : 'production'
        const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(rendererMetaContentSecurityPolicy(mode, platform))}" />`
        const charset = /<meta\s+charset=[^>]*>/iu.exec(html)
        if (charset) return html.replace(charset[0], `${charset[0]}\n    ${meta}`)
        if (/<head[^>]*>/iu.test(html)) return html.replace(/<head[^>]*>/iu, (head) => `${head}\n    ${meta}`)
        throw new Error('index.html has no <head>; cannot install the renderer Content-Security-Policy.')
      },
    },
  }
}
