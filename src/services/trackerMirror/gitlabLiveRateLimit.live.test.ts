import { isHttpError } from '../../domain/httpClient'
import { expect, it } from 'vitest'
import { describeOptIn } from '../../test/skipPolicy'
import { liveBaseUrl, liveEnabled, liveLink, liveTransport, type LiveRequestLog } from '../../test/liveTrackerHarness'
import { createGitLabConnector } from './gitlabConnector'

/**
 * The GitLab live gate's 429 check, run by scripts/gitlab-live-test.mjs after
 * it turned on GitLab's authenticated-API throttle (15 requests a minute): a
 * burst meets a real 429 with Retry-After; the shared HTTP client waits out a
 * short one and stops with a typed `rate-limited` error (how long to wait) on
 * a long one, so the mirror run backs off.
 */
describeOptIn(liveEnabled, 'set POUTINE_LIVE=1, POUTINE_GITLAB_LIVE_URL and POUTINE_GITLAB_LIVE_TOKEN (scripts/gitlab-live-test.mjs does)')(`GitLab live gate — rate limits (${liveBaseUrl})`, () => {
  it('meets a real 429 + Retry-After and handles it', async () => {
    const exchanges: LiveRequestLog = []
    const connector = createGitLabConnector(await liveTransport('api', exchanges), { maxRetries: 1, maxRetryWaitMs: 0 })
    let stopped: unknown = null
    for (let attempt = 0; attempt < 40 && !stopped; attempt += 1) {
      try {
        await connector.listItems(liveLink(), {})
      } catch (error) {
        stopped = error
      }
    }
    const statuses = exchanges.map((exchange) => exchange.status)
    expect(statuses, `statuses=${statuses.join(',') || 'none'} stopped=${stopped instanceof Error ? stopped.message : String(stopped)}`).toContain(429)
    expect(isHttpError(stopped) && stopped.code).toBe('rate-limited')
    expect(isHttpError(stopped) ? stopped.retryAfterMs : 0).toBeGreaterThan(0)
    expect(String((stopped as Error).message)).toMatch(/GitLab is rate limiting requests; retry in \d+ s/u)
  })
})
