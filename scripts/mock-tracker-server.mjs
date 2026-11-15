#!/usr/bin/env node
// Runs the in-repo mock issue tracker for real-app checks of the tracker
// mirror — never a real Jira, Asana or GitLab.
//   node scripts/mock-tracker-server.mjs [--port 4010] [--token mock-token] [--seed 3] [--flavor generic|asana|gitlab|jira-cloud|jira-datacenter]
// generic (src/test/mockTracker/mockTrackerServer.ts): link it in Settings →
//   Tracker mirror as "Mock tracker", address http://127.0.0.1:<port>, project
//   MOCK, token <token>. Needs a build with the mock connector: `npm run dev`
//   or VITE_POUTINE_MOCK_TRACKER=1 npm run dev:temp.
// asana (src/test/mockTracker/mockAsanaServer.ts): link it as "Asana", address
//   http://127.0.0.1:<port>, the project id printed below, token <token>.
// gitlab (src/test/mockTracker/mockGitLabServer.ts): link it as "GitLab", address
//   http://127.0.0.1:<port>, project mock-group/mock-project (or 42), token <token>;
//   the token belongs to demo@example.com; Cy Diaz hides their email (People mapping).
// jira-cloud / jira-datacenter (src/test/mockTracker/mockJira.ts, served by the
//   generic server under /rest/api/): link it as "Jira", address
//   http://127.0.0.1:<port>, project MOCK; Cloud signs in with account email
//   mock@example.com + the token, Data Center with the token alone.
import { startMockTrackerServer } from '../src/test/mockTracker/mockTrackerServer.ts'
import { startMockAsanaServer } from '../src/test/mockTracker/mockAsanaServer.ts'
import { startMockGitLabServer } from '../src/test/mockTracker/mockGitLabServer.ts'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const port = Number(flag('--port', '4010'))
const token = flag('--token', 'mock-token')
const seed = Number(flag('--seed', '0'))
const flavor = flag('--flavor', 'generic')

let server
if (flavor === 'asana') {
  server = await startMockAsanaServer({
    port,
    token,
    users: [{ gid: '1200000000000002', email: 'demo@example.com', name: 'Demo User' }],
    teams: [{ gid: '1200000000000003', name: 'Garden crew' }],
    teamField: { name: 'Team', subtype: 'enum', options: ['Garden crew'] },
  })
  for (let index = 1; index <= seed; index += 1) server.seedTask({ name: `Mock Asana task ${index}` })
  console.log(`Mock Asana on ${server.url} (project ${server.projectGid}, token ${server.token}); Ctrl-C to stop.`)
} else if (flavor === 'gitlab') {
  server = await startMockGitLabServer({
    port,
    token,
    users: [
      { id: 1, username: 'demo', name: 'Demo User', email: 'demo@example.com' },
      { id: 2, username: 'cy', name: 'Cy Diaz', email: 'cy.private@example.com' },
    ],
  })
  for (let index = 1; index <= seed; index += 1) server.seedIssue({ title: `Mock GitLab issue ${index}`, ...(index === 1 ? { assigneeIds: [2] } : {}) })
  console.log(`Mock GitLab on ${server.url} (project ${server.projectPath} = ${server.projectId}, token ${server.token}); Ctrl-C to stop.`)
} else if (flavor === 'jira-cloud' || flavor === 'jira-datacenter') {
  const jiraFlavor = flavor === 'jira-cloud' ? 'cloud' : 'datacenter'
  server = await startMockTrackerServer({
    port,
    token,
    jira: {
      flavor: jiraFlavor,
      users: [{ id: jiraFlavor === 'cloud' ? '557058:demo' : 'demo', displayName: 'Demo User', email: 'demo@example.com' }],
      teams: [{ id: 'team-demo', name: 'Demo team' }],
      groups: ['demo-team'],
    },
  })
  for (let index = 1; index <= seed; index += 1) server.jira.seedIssue({ summary: `Mock Jira issue ${index}` })
  console.log(`Mock Jira ${jiraFlavor} on ${server.url} (project MOCK, token ${server.token}${jiraFlavor === 'cloud' ? `, account ${server.jira.accountEmail}` : ''}); Ctrl-C to stop.`)
} else if (flavor === 'generic') {
  server = await startMockTrackerServer({
    port,
    token,
    users: [{ accountId: 'acct-demo', email: 'demo@example.com', name: 'Demo User' }],
  })
  for (let index = 1; index <= seed; index += 1) server.seedItem({ title: `Mock issue ${index}` })
  console.log(`Mock tracker on ${server.url} (project MOCK, token ${server.token}); Ctrl-C to stop.`)
} else {
  console.error(`Unknown --flavor ${flavor} (generic | asana | gitlab | jira-cloud | jira-datacenter).`)
  process.exit(1)
}
const stop = () => { void server.close().then(() => process.exit(0)) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
