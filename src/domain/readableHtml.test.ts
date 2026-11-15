import { describe, expect, it, vi } from 'vitest'
import { planBrowserClipImport } from './browserClipImport'
import { extractReadableFromHtml } from './readableHtml'

const articleHtml = `
<html>
  <head>
    <title>Fallback Title — Site Name</title>
    <meta property="og:title" content="How Vaults Sync" />
    <style>.nav { color: red }</style>
    <script>console.log('tracking')</script>
  </head>
  <body>
    <nav><ul><li><a href="/">Home</a></li><li><a href="/pricing">Pricing</a></li></ul></nav>
    <header>Site chrome header</header>
    <aside><p>Subscribe to our totally relevant newsletter for more content like this!</p></aside>
    <article>
      <h1>How Vaults Sync</h1>
      <p>Vault synchronization works by exchanging git bundles between paired devices over the local network without any cloud dependency.</p>
      <h2>Pairing</h2>
      <p>Devices exchange an identity key during pairing and verify it on every subsequent connection to prevent impersonation attacks.</p>
      <ul><li>Fast local discovery</li><li>Offline friendly</li></ul>
      <blockquote>Sync should be boring.</blockquote>
    </article>
    <footer>© 2026 Example — Terms — Privacy</footer>
  </body>
</html>`

describe('extractReadableFromHtml', () => {
  it('prefers og:title and strips navigation/header/footer/script boilerplate', () => {
    const readable = extractReadableFromHtml(articleHtml)
    expect(readable.title).toBe('How Vaults Sync')
    expect(readable.text).toContain('Vault synchronization works')
    expect(readable.text).toContain('identity key during pairing')
    expect(readable.text).not.toContain('Pricing')
    expect(readable.text).not.toContain('Site chrome header')
    expect(readable.text).not.toContain('newsletter')
    expect(readable.text).not.toContain('© 2026')
    expect(readable.text).not.toContain('tracking')
  })

  it('flattens headings, lists, and quotes into simple markdown', () => {
    const readable = extractReadableFromHtml(articleHtml)
    expect(readable.markdown).toContain('# How Vaults Sync')
    expect(readable.markdown).toContain('## Pairing')
    expect(readable.markdown).toContain('- Fast local discovery')
    expect(readable.markdown).toContain('> Sync should be boring.')
  })

  it('falls back to the densest paragraph container when no article/main exists', () => {
    const readable = extractReadableFromHtml(`
      <html><head><title>Dense</title></head><body>
        <div class="sidebar"><p>Ad</p><p>More ads</p></div>
        <div class="content">
          <p>This is the first long paragraph of the actual content, easily the densest text on the page by a wide margin.</p>
          <p>And a second long paragraph continues the body of the piece with even more meaningful words for the reader.</p>
        </div>
      </body></html>`)
    expect(readable.title).toBe('Dense')
    expect(readable.text).toContain('first long paragraph')
    expect(readable.text).not.toContain('More ads')
  })

  it('returns empty extraction for empty input', () => {
    expect(extractReadableFromHtml('')).toEqual({ title: '', text: '', markdown: '', html: '' })
  })
})

describe('planBrowserClipImport with page HTML', () => {
  it('fills source readable text and title from the HTML heuristic', async () => {
    const plan = await planBrowserClipImport({
      url: 'https://example.com/post',
      pageHtml: articleHtml,
      now: '2026-07-07T10:00:00.000Z',
    })
    expect(plan.source.name).toBe('How Vaults Sync')
    expect(plan.source.readableText).toContain('Vault synchronization works')
    expect(plan.source.readableText).not.toContain('Pricing')
    const readableAsset = plan.assets.find((asset) => asset.relativePath.endsWith('.md'))
    expect(String(readableAsset?.content)).toContain('# How Vaults Sync')
    expect(String(readableAsset?.content)).toContain('## Pairing')
  })

  // F2: the extension sends the user's note AND the page; the page's text still comes from the page.
  it('the extension path (note markdown + page HTML) and the in-app path make the same source; the note markdown is the note body only', async () => {
    const page = { title: 'Curated title', url: 'https://example.com/post', excerpt: 'Sync should be boring.', pageHtml: articleHtml, now: '2026-07-07T10:00:00.000Z' }
    const extension = await planBrowserClipImport({ ...page, noteMarkdown: '# Curated\n\nHand-written clip.' })
    const inApp = await planBrowserClipImport({ ...page })
    expect(extension.source.readableText).toContain('Vault synchronization works')
    expect(extension.source).toEqual(inApp.source)
    expect(extension.assets).toEqual(inApp.assets)
    expect(extension.note.body).toBe('# Curated\n\nHand-written clip.')
    expect(extension.assets.map((asset) => String(asset.content)).join('\n')).not.toContain('Hand-written clip')
  })

  // F10: the page's own markup is never stored; the readable HTML is inert.
  it('stores no page markup: the readable HTML is escaped text in allow-listed tags, with a CSP that loads nothing', async () => {
    const hostile = articleHtml.replace('</article>', '<p>Click <img src=x onerror="alert(1)"> &lt;script&gt;alert(2)&lt;/script&gt; here please</p><iframe srcdoc="&lt;script&gt;alert(3)&lt;/script&gt;"></iframe><form action="https://evil.test"><input name=q></form></article>')
    const plan = await planBrowserClipImport({ url: 'https://example.com/post', pageHtml: hostile, now: '2026-07-07T10:00:00.000Z' })
    const html = String(plan.assets.find((asset) => asset.relativePath === plan.source.readableHtmlPath)?.content)
    expect(plan.source.readableHtmlPath).toMatch(/\/readable_[a-f0-9]{12}\.html$/u)
    expect(html).toContain(`content="default-src 'none'"`)
    expect(html).toContain('<h1>How Vaults Sync</h1>')
    expect(html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
    for (const banned of ['<script', 'onerror', '<iframe', 'srcdoc', 'alert(3)', '<form', '<img', 'evil.test', '<nav']) expect(html).not.toContain(banned)
    for (const asset of plan.assets) expect(String(asset.content)).not.toContain('onerror')

    // Electron main has no DOMParser: the regex fallback stores the same inert kind of document.
    vi.stubGlobal('DOMParser', undefined)
    try {
      const fallback = await planBrowserClipImport({ url: 'https://example.com/post', pageHtml: hostile, now: '2026-07-07T10:00:00.000Z' })
      const fallbackHtml = String(fallback.assets.find((asset) => asset.relativePath === fallback.source.readableHtmlPath)?.content)
      expect(fallbackHtml).toContain('Vault synchronization works')
      for (const banned of ['<script', 'onerror', '<iframe', 'srcdoc', '<form', '<img', 'evil.test']) expect(fallbackHtml).not.toContain(banned)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
