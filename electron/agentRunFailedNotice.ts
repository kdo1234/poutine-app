import type { AgentRunLogEntry } from '../src/domain/agentRunLog'
import type { NoticeEvent } from '../src/platform/noticeChannel'

/**
 * The in-app record of a failed scheduled run (docs/design/notice-channel.md, unit 3). Main also posts
 * the OS notification, so `osPosted` tells the renderer to post none and not to count it again. The
 * ref is the run id (the run log's key); the error text stays in the run log (SEC-7).
 */
export function agentRunFailedNotice(root: string, entry: Pick<AgentRunLogEntry, 'runId' | 'agentName'>): NoticeEvent {
  return {
    key: `agent-run:${entry.runId}`,
    op: 'raise',
    code: 'agent-run-failed',
    subject: { root, name: entry.agentName },
    ref: entry.runId,
    osPosted: true,
  }
}
