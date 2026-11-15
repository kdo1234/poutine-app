#!/usr/bin/env node
import { splitLines } from './lib/splitLines.mjs'
// Live gate for the GitLab tracker connector (docs/tracker-mirror.md "GitLab" → "Tests"):
// runs the connector, the tracker relay and the mirror engine against a REAL GitLab in a
// throwaway local container, as a NON-admin user. Opt-in only — never part of `npm test`.
//
//   npm run tracker:gitlab:live                 the whole gate (~10–15 min, most of it GitLab booting)
//   npm run tracker:gitlab:live -- --boot-timeout 25   minutes to wait for GitLab (default 20)
//
// What it does:
//   1. checks Docker (Colima) answers and the pinned image is already present — it never pulls;
//   2. starts `gitlab/gitlab-ce:19.4.1-ce.0` (pinned digest) with `--rm`, no volumes, published
//      only on 127.0.0.1 at a random free port, tuned for low memory (puma single mode,
//      sidekiq concurrency 2, monitoring/KAS/registry off), root password = a random value
//      generated here and handed over through the environment (never on a command line);
//   3. waits for GitLab to answer (first boot takes minutes);
//   4. provisions with `gitlab-rails runner` only: three non-admin users (the token user with a
//      private email, one with a public email, one without), a private project with them as
//      members, and personal access tokens for the NON-admin token user (api; read_api; one
//      expired; one revoked);
//   5. runs src/services/trackerMirror/gitlabLive.live.test.ts (vitest.live.config.ts) as that
//      user only; then turns on GitLab's authenticated-API throttle and runs the 429 check;
//   6. removes the container — also on failure or Ctrl-C.
// Credentials exist only inside the container and in this process's memory / its child's
// environment: never printed, never written to the repo. The container is a test fixture —
// nothing in the app installs or ships GitLab.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sleep } from './lib/scriptBasics.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const liveImage = 'gitlab/gitlab-ce:19.4.1-ce.0'
export const liveImageDigest = 'sha256:9b33b45b9f42d176bada85ee5ecb81ddab7e506c435f44cd582206e284b2809c'
const minute = 60_000

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const bootTimeoutMs = Number(option('--boot-timeout', '20')) * minute

const log = (line) => console.log(`[tracker:gitlab:live] ${line}`)

export function docker(argv, { input, env, timeoutMs = 2 * minute } = {}) {
  const result = spawnSync('docker', argv, { encoding: 'utf8', input, env: env ? { ...process.env, ...env } : process.env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error }
}

/** The low-memory Omnibus settings for a throwaway CI GitLab. */
export function omnibusConfig(port) {
  return [
    `external_url 'http://127.0.0.1:${port}'`,
    "nginx['listen_port'] = 80",
    "puma['worker_processes'] = 0",
    "sidekiq['concurrency'] = 2",
    "prometheus_monitoring['enable'] = false",
    "gitlab_kas['enable'] = false",
    "registry['enable'] = false",
    "gitlab_rails['application_settings_cache_seconds'] = 0",
    "postgresql['shared_buffers'] = '256MB'",
    "gitlab_rails['env'] = { 'MALLOC_CONF' => 'dirty_decay_ms:1000,muzzy_decay_ms:1000' }",
  ].join('; ')
}

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolvePort(port))
    })
  })
}


/** Runs Ruby inside the container through `gitlab-rails runner`; the script's last stdout line is JSON. */
export function railsRunner(container, ruby, label) {
  const path = `/tmp/poutine-${label}.rb`
  const write = docker(['exec', '-i', container, 'sh', '-c', `cat > ${path}`], { input: ruby })
  if (write.status !== 0) throw new Error(`could not copy the ${label} script into the container: ${write.stderr.trim()}`)
  const run = docker(['exec', container, 'gitlab-rails', 'runner', path], { timeoutMs: 10 * minute })
  docker(['exec', container, 'rm', '-f', path])
  if (run.status !== 0) {
    // Ruby errors only; the script never prints a secret before its final line.
    throw new Error(`gitlab-rails runner (${label}) failed: ${splitLines((run.stderr || run.stdout).trim()).slice(-15).join('\n')}`)
  }
  const last = splitLines(run.stdout.trim()).pop() ?? ''
  try {
    return JSON.parse(last)
  } catch {
    throw new Error(`gitlab-rails runner (${label}) printed no result line.`)
  }
}

/** Provisioning as GitLab's own Ruby: users, project, memberships, tokens. Prints one JSON line. */
export const provisionRuby = String.raw`
require 'json'
require 'securerandom'
admin = User.find_by_username('root')
org = defined?(Organizations::Organization) ? Organizations::Organization.default_organization : nil
def password
  "#{SecureRandom.alphanumeric(24)}aA1!"
end
make_user = lambda do |username, name, email, public_email|
  user = User.find_by_username(username)
  unless user
    pw = password
    attrs = { username: username, name: name, email: email, password: pw, password_confirmation: pw, skip_confirmation: true }
    user = User.new(attrs)
    user.assign_personal_namespace(org) if user.respond_to?(:assign_personal_namespace) && org
    user.save!
  end
  user.confirm if user.respond_to?(:confirm) && !user.confirmed?
  if public_email
    user.update!(public_email: public_email)
  end
  user
end
ana = make_user.call('poutine-ana', 'Ana Silva', 'ana.silva@corp.test', nil)
bo = make_user.call('poutine-bo', 'Bo Chen', 'bo.chen@corp.test', 'bo.chen@corp.test')
cy = make_user.call('poutine-cy', 'Cy Diaz', 'cy.diaz@corp.test', nil)
project = Project.find_by_full_path('root/poutine-mirror')
unless project
  params = { name: 'poutine-mirror', path: 'poutine-mirror', namespace_id: admin.namespace.id, visibility_level: Gitlab::VisibilityLevel::PRIVATE, initialize_with_readme: false }
  params[:organization_id] = org.id if org
  project = Projects::CreateService.new(admin, params).execute
  raise "project not created: #{project.errors.full_messages.join(', ')}" unless project.persisted?
end
[[ana, Gitlab::Access::DEVELOPER], [bo, Gitlab::Access::DEVELOPER], [cy, Gitlab::Access::REPORTER]].each do |user, level|
  project.add_member(user, level) unless project.member?(user)
end
make_token = lambda do |name, scopes|
  attrs = { name: name, scopes: scopes, expires_at: 7.days.from_now.to_date }
  attrs[:organization] = org if org && PersonalAccessToken.column_names.include?('organization_id')
  ana.personal_access_tokens.create!(attrs)
end
api = make_token.call('poutine-live-api', [:api])
read_api = make_token.call('poutine-live-read-api', [:read_api])
expired = make_token.call('poutine-live-expired', [:api])
expired.update_column(:expires_at, 2.days.ago.to_date)
revoked = make_token.call('poutine-live-revoked', [:api])
revoked.revoke!
puts({
  projectId: project.id,
  projectPath: project.full_path,
  users: { ana: { id: ana.id, email: ana.email }, bo: { id: bo.id, publicEmail: bo.public_email }, cy: { id: cy.id } },
  rootId: admin.id,
  tokens: { api: api.token, readApi: read_api.token, expired: expired.token, revoked: revoked.token },
}.to_json)
`

/** Authenticated-API throttle low enough for a short burst to hit 429. */
export const throttleRuby = String.raw`
require 'json'
ApplicationSetting.current_without_cache.update!(throttle_authenticated_api_enabled: true, throttle_authenticated_api_requests_per_period: 15, throttle_authenticated_api_period_in_seconds: 60)
puts({ ok: true }.to_json)
`

export async function waitForGitLab(baseUrl, container) {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < bootTimeoutMs) {
    const state = docker(['inspect', '--format', '{{.State.Running}}', container])
    if (state.stdout.trim() !== 'true') throw new Error('the GitLab container stopped while booting (out of memory? `docker logs` was not kept).')
    try {
      const response = await fetch(`${baseUrl}/api/v4/version`, { signal: AbortSignal.timeout(10_000) })
      last = String(response.status)
      if (response.status === 401 || response.status === 200) return Date.now() - started
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await sleep(10_000)
    if ((Date.now() - started) % (2 * minute) < 10_000) log(`still booting (${Math.round((Date.now() - started) / minute)} min, last answer: ${last})`)
  }
  throw new Error(`GitLab did not answer within ${Math.round(bootTimeoutMs / minute)} min (last: ${last}).`)
}

/** Polls an authenticated read until it is not a 502/503. Returns the status that recovered. */
async function waitForApi(baseUrl, token) {
  const deadline = Date.now() + 2 * minute
  let last = ''
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/v4/version`, {
        headers: { 'PRIVATE-TOKEN': token },
        signal: AbortSignal.timeout(10_000),
      })
      last = String(response.status)
      if (response.status !== 502 && response.status !== 503) return response.status
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await sleep(2_000)
  }
  throw new Error(`GitLab API did not recover within 2 min after the throttle change (last: ${last}).`)
}

function runVitest(files, env) {
  return new Promise((resolveRun) => {
    const child = spawn('npx', ['vitest', 'run', '--config', 'vitest.live.config.ts', '--reporter', 'verbose', ...files], {
      cwd: repoRoot,
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.on('exit', (code, signal) => resolveRun(code ?? (signal ? 1 : 0)))
  })
}

async function main() {
  const info = docker(['info', '--format', '{{.ServerVersion}}'])
  if (info.status !== 0) throw new Error(`Docker does not answer (${splitLines((info.stderr || info.error?.message || '').trim())[0]}). Start it first, e.g. \`colima start\`.`)
  const image = docker(['image', 'inspect', '--format', '{{json .RepoDigests}}', liveImage])
  if (image.status !== 0) throw new Error(`The pinned image ${liveImage} is not present; this gate never pulls it. Pull it once yourself (docker pull ${liveImage}@${liveImageDigest}).`)
  if (!image.stdout.includes(liveImageDigest)) throw new Error(`${liveImage} is present but not the pinned digest ${liveImageDigest}.`)

  const port = await freePort()
  const container = `poutine-tracker-live-${randomBytes(4).toString('hex')}`
  const baseUrl = `http://127.0.0.1:${port}`
  const rootPassword = `${randomBytes(18).toString('base64url')}aA1!`
  let started = false
  const teardown = () => {
    if (!started) return
    started = false
    log(`removing ${container}`)
    docker(['rm', '-f', container], { timeoutMs: 3 * minute })
  }
  const onSignal = (signal) => {
    log(`${signal}: tearing the container down`)
    teardown()
    process.exit(130)
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  process.on('exit', teardown)

  try {
    log(`starting ${liveImage} as ${container} on ${baseUrl} (throwaway, --rm, no volumes)`)
    const run = docker([
      'run', '--detach', '--rm', '--pull', 'never', '--name', container,
      '--publish', `127.0.0.1:${port}:80`, '--shm-size', '256m',
      '--env', 'GITLAB_ROOT_PASSWORD', '--env', 'GITLAB_OMNIBUS_CONFIG',
      `${liveImage}@${liveImageDigest}`,
    ], { env: { GITLAB_ROOT_PASSWORD: rootPassword, GITLAB_OMNIBUS_CONFIG: omnibusConfig(port) } })
    if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr.trim()}`)
    started = true
    const bootMs = await waitForGitLab(baseUrl, container)
    log(`GitLab answers after ${Math.round(bootMs / 1000)} s; provisioning (gitlab-rails runner)`)
    const fixture = railsRunner(container, provisionRuby, 'provision')
    const { tokens, ...publicFixture } = fixture
    log(`provisioned project ${publicFixture.projectPath} (${publicFixture.projectId}) and non-admin users ${Object.values(publicFixture.users).map((user) => user.id).join(', ')}`)
    const env = {
      POUTINE_LIVE: '1',
      POUTINE_GITLAB_LIVE_URL: baseUrl,
      POUTINE_GITLAB_LIVE_FIXTURE: JSON.stringify(publicFixture),
      POUTINE_GITLAB_LIVE_TOKEN: tokens.api,
      POUTINE_GITLAB_LIVE_TOKEN_READ_API: tokens.readApi,
      POUTINE_GITLAB_LIVE_TOKEN_EXPIRED: tokens.expired,
      POUTINE_GITLAB_LIVE_TOKEN_REVOKED: tokens.revoked,
    }
    const mainExit = await runVitest(['src/services/trackerMirror/gitlabLive.live.test.ts'], env)
    log('turning on the authenticated-API throttle for the 429 check')
    railsRunner(container, throttleRuby, 'throttle')
    // gitlab-rails runner loads a second app and the low-memory Puma often
    // answers 502 for a few seconds after it. The 429 check is a burst, so
    // wait until the API itself answers before counting that burst.
    const recovered = await waitForApi(baseUrl, tokens.api)
    log(`GitLab API answered ${recovered} after the throttle change`)
    const rateExit = await runVitest(['src/services/trackerMirror/gitlabLiveRateLimit.live.test.ts'], env)
    const ok = mainExit === 0 && rateExit === 0
    log(ok ? 'PASS — the connector works against a real GitLab as a non-admin user' : `FAIL (main suite exit ${mainExit}, 429 check exit ${rateExit})`)
    process.exitCode = ok ? 0 : 1
  } finally {
    teardown()
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`[tracker:gitlab:live] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
