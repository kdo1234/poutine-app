import { splitLines } from './lib/splitLines.mjs'
import { describe, expect, it } from 'vitest'
import { liveImage, liveImageDigest, omnibusConfig, provisionRuby } from './gitlab-live-test.mjs'

// The GitLab live gate's fixed parts (the gate itself runs only through `npm run tracker:gitlab:live`).
describe('GitLab live gate script', () => {
  it('pins the image by tag and digest', () => {
    expect(liveImage).toBe('gitlab/gitlab-ce:19.4.1-ce.0')
    expect(liveImageDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
  })

  it('tunes the throwaway GitLab for low memory and serves it on the published port', () => {
    const config = omnibusConfig(48123)
    expect(config).toContain("external_url 'http://127.0.0.1:48123'")
    expect(config).toContain("nginx['listen_port'] = 80")
    expect(config).toContain("puma['worker_processes'] = 0")
    expect(config).toContain("sidekiq['concurrency'] = 2")
    expect(config).toContain("prometheus_monitoring['enable'] = false")
  })

  it('provisions non-admin users and their tokens, and prints secrets only in its final JSON line', () => {
    expect(provisionRuby).not.toMatch(/admin:\s*true/u)
    expect(provisionRuby).toMatch(/ana\.personal_access_tokens\.create!/u)
    const prints = splitLines(provisionRuby).filter((line) => /\b(puts|print|p)\b/u.test(line))
    expect(prints).toHaveLength(1)
  })
})
