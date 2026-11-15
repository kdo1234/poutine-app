#!/usr/bin/env node
// The GitLab of the multi-user test (docs/gitlab-multi-user-test-plan.md): a long-lived
// gitlab-ce container on this Mac, kept between sittings, with three non-admin users and the
// seven private vault projects of the plan. Opt-in, never in `npm test`.
//
//   node scripts/dev/gitlab-multiuser/env.mjs up       start (or reuse) the container and provision it
//   node scripts/dev/gitlab-multiuser/env.mjs status   whether it runs, and where
//   node scripts/dev/gitlab-multiuser/env.mjs down     remove the container, its volume and the credentials
//
// The image is the live gate's pinned one and is never pulled. The container is published only on
// 127.0.0.1. Credentials (the users' tokens) go to a folder beside the repo,
// poutine-gitlab-multiuser/credentials.json, mode 0600, and are never printed.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { docker, freePort, liveImage, liveImageDigest, omnibusConfig, railsRunner, waitForGitLab } from '../../gitlab-live-test.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const runDir = resolve(repoRoot, '..', 'poutine-gitlab-multiuser')
const credentialsPath = resolve(runDir, 'credentials.json')
const container = 'poutine-gitlab-multiuser'
const volume = 'poutine-gitlab-multiuser-data'
const log = (line) => console.log(`[gitlab-multiuser] ${line}`)

/** The plan's people and vaults: who is in which project (Developer). */
export const people = ['ana', 'ben', 'cai']
export const vaults = {
  team: ['ana', 'ben', 'cai'],
  'ana-ben': ['ana', 'ben'],
  'ben-cai': ['ben', 'cai'],
  'ana-cai': ['ana', 'cai'],
  'ana-solo': ['ana'],
  'ben-solo': ['ben'],
  'cai-solo': ['cai'],
}

/** Provisioning as GitLab's own Ruby, idempotent: the group, the users (Ben with a public email),
 *  the private projects with their members, `main` protected (Developers push, no force push),
 *  and one api + write_repository token per user. Prints one JSON line. */
export function provisionRuby(plan = vaults) {
  return String.raw`
admin = User.find_by_username('root')
org = Organizations::Organization.first
people = ${JSON.stringify(people)}
plan = ${JSON.stringify(plan)}
users = {}
people.each do |name|
  user = User.find_by_username(name)
  unless user
    user = Users::CreateService.new(admin, name: name.capitalize, username: name, email: "#{name}@poutine-test.invalid", password: SecureRandom.base64(24) + 'aA1!', skip_confirmation: true, organization_id: org&.id).execute
    user = user.payload[:user] if user.respond_to?(:payload)
  end
  user.update!(public_email: user.email) if name == 'ben' && user.public_email.blank?
  users[name] = user
end
group = Group.find_by_full_path('poutine-test')
unless group
  group = Groups::CreateService.new(admin, name: 'poutine-test', path: 'poutine-test', visibility_level: Gitlab::VisibilityLevel::PRIVATE, organization_id: org&.id).execute
  group = group.payload[:group] if group.respond_to?(:payload)
end
projects = {}
plan.each do |vault, members|
  project = Project.find_by_full_path("poutine-test/#{vault}")
  unless project
    project = Projects::CreateService.new(admin, name: vault, path: vault, namespace_id: group.id, visibility_level: Gitlab::VisibilityLevel::PRIVATE, organization_id: org&.id).execute
    raise "project #{vault} not created: #{project.errors.full_messages.join(', ')}" unless project.persisted?
  end
  members.each { |name| project.add_member(users[name], :developer) unless project.member?(users[name]) }
  unless project.protected_branches.find_by(name: 'main')
    project.protected_branches.create!(name: 'main', allow_force_push: false,
      push_access_levels_attributes: [{ access_level: Gitlab::Access::DEVELOPER }],
      merge_access_levels_attributes: [{ access_level: Gitlab::Access::DEVELOPER }])
  end
  projects[vault] = { id: project.id, path: project.full_path }
end
tokens = {}
users.each do |name, user|
  token = user.personal_access_tokens.create!(name: "poutine-multiuser-#{SecureRandom.hex(3)}", scopes: [:api, :write_repository], expires_at: 30.days.from_now)
  tokens[name] = token.token
end
puts({ users: users.transform_values { |user| { id: user.id, username: user.username } }, projects: projects, tokens: tokens }.to_json)
`
}

// The port comes from HostConfig.PortBindings, which a stopped container keeps; NetworkSettings.Ports is empty
// while it is stopped, so reading that made a stopped container look absent and `up` then failed on the name.
function running() {
  const state = docker(['inspect', '--format', '{{.State.Running}} {{(index (index .HostConfig.PortBindings "80/tcp") 0).HostPort}}', container])
  if (state.status !== 0) return null
  const [isRunning, port] = state.stdout.trim().split(' ')
  return { running: isRunning === 'true', port: Number(port) }
}

async function up() {
  const info = docker(['info', '--format', '{{.ServerVersion}}'])
  if (info.status !== 0) throw new Error('Docker does not answer. Start it first: colima start --memory 6')
  const image = docker(['image', 'inspect', '--format', '{{json .RepoDigests}}', liveImage])
  if (image.status !== 0 || !image.stdout.includes(liveImageDigest)) throw new Error(`The pinned image ${liveImage}@${liveImageDigest} is not present; this script never pulls it.`)
  let state = running()
  if (state && !state.running) {
    docker(['start', container], { timeoutMs: 3 * 60_000 })
    state = running()
  }
  if (!state) {
    const port = await freePort()
    log(`starting ${container} on http://127.0.0.1:${port} (volume ${volume}, kept between sittings)`)
    const run = docker([
      'run', '--detach', '--pull', 'never', '--name', container,
      '--publish', `127.0.0.1:${port}:80`, '--shm-size', '256m', '--volume', `${volume}:/var/opt/gitlab`,
      '--env', 'GITLAB_ROOT_PASSWORD', '--env', 'GITLAB_OMNIBUS_CONFIG',
      `${liveImage}@${liveImageDigest}`,
    ], { env: { GITLAB_ROOT_PASSWORD: `${randomBytes(18).toString('base64url')}aA1!`, GITLAB_OMNIBUS_CONFIG: omnibusConfig(port) } })
    if (run.status !== 0) throw new Error(`docker run failed: ${run.stderr.trim()}`)
    state = running()
  }
  const baseUrl = `http://127.0.0.1:${state.port}`
  const bootMs = await waitForGitLab(baseUrl, container)
  log(`GitLab answers after ${Math.round(bootMs / 1000)} s; provisioning`)
  const provisioned = railsRunner(container, provisionRuby(), 'provision')
  mkdirSync(runDir, { recursive: true })
  writeFileSync(credentialsPath, `${JSON.stringify({ baseUrl, members: vaults, ...provisioned }, null, 2)}\n`, { mode: 0o600 })
  chmodSync(credentialsPath, 0o600)
  log(`ready: ${Object.keys(provisioned.projects).length} projects, users ${Object.keys(provisioned.users).join(', ')}; credentials in ${credentialsPath}`)
}

function status() {
  const state = running()
  if (!state) return log('not created')
  log(`${state.running ? 'running' : 'stopped'} on http://127.0.0.1:${state.port}; credentials ${existsSync(credentialsPath) ? 'present' : 'missing'}`)
}

function down() {
  docker(['rm', '-f', container], { timeoutMs: 3 * 60_000 })
  docker(['volume', 'rm', '-f', volume])
  rmSync(credentialsPath, { force: true })
  log('removed the container, its volume and the credentials')
}

/** The credentials `up` wrote (for the other scripts of the test). */
export function readCredentials() {
  return JSON.parse(readFileSync(credentialsPath, 'utf8'))
}

if (import.meta.main) {
  const command = process.argv[2]
  const run = command === 'up' ? up : command === 'status' ? status : command === 'down' ? down : null
  if (!run) {
    console.error('usage: node scripts/dev/gitlab-multiuser/env.mjs up|status|down')
    process.exitCode = 2
  } else {
    Promise.resolve(run()).catch((error) => {
      console.error(`[gitlab-multiuser] ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    })
  }
}
