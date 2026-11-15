import { describe, expect, it } from 'vitest'
import { parseSlashArgs, parseSlashArgsResult, parseSlashCommand, slashCommandDefinitions, slashMentionNames, taskSlashTitle } from './commands'
import { slashCommandConfigs } from './slashCommandConfig'

describe('slash commands', () => {
  it('parses supported commands from the slash command config', () => {
    expect(parseSlashCommand('/task Finish task dueDate:2026-05-20')).toEqual({
      name: 'task',
      args: 'Finish task dueDate:2026-05-20',
    })
    expect(parseSlashCommand('/extract Alex should review the plan')).toEqual({
      name: 'extract',
      args: 'Alex should review the plan',
    })
    expect(slashCommandDefinitions.map((definition) => definition.name)).toEqual(slashCommandConfigs.map((definition) => definition.name))
  })

  it('rejects removed commands', () => {
    expect(parseSlashCommand('/tasks')).toEqual({ name: 'unknown', rawName: 'tasks', args: '' })
    expect(parseSlashCommand('/transcript date:2026-05-20')).toEqual({ name: 'unknown', rawName: 'transcript', args: 'date:2026-05-20' })
    expect(parseSlashCommand('/record')).toEqual({ name: 'unknown', rawName: 'record', args: '' })
  })

  it('treats plain input as chat', () => {
    expect(parseSlashCommand('What changed today?')).toEqual({
      name: 'chat',
      args: 'What changed today?',
    })
  })

  it('treats unsupported slash input as unknown instead of help', () => {
    expect(parseSlashCommand('/abc extra')).toEqual({
      name: 'unknown',
      rawName: 'abc',
      args: 'extra',
    })
  })

  it('parses canonical slash args', () => {
    expect(parseSlashArgs('title:Review plan status:done assignees:Riley', 'task')).toEqual({
      title: 'Review plan',
      status: 'done',
      assignees: 'Riley',
    })
  })

  it('expands unambiguous canonical argument name and value prefixes', () => {
    expect(parseSlashArgsResult('T:"Review plan" S:op U:t', 'task')).toEqual({
      args: {
        title: 'Review plan',
        status: 'open',
        urgent: 'true',
      },
    })
    expect(parseSlashArgsResult('TI:"Fix it" ST:d urgent:f', 'task')).toEqual({
      args: {
        title: 'Fix it',
        status: 'done',
        urgent: 'false',
      },
    })
    expect(parseSlashArgsResult('STA:n', 'task')).toEqual({
      args: {
        status: 'new',
      },
    })
  })

  it('returns parse errors for ambiguous prefixes and non-canonical boolean aliases', () => {
    expect(parseSlashArgsResult('p:Project X', 'task').error).toBe('Ambiguous /task parameter "p". Use one of: project, parentTaskId.')
    expect(parseSlashArgsResult('urgent:yes', 'task').error).toBe('Invalid value "yes" for urgent. Use true or false.')
  })

  it('parses model-emitted title-case and equals slash args', () => {
    expect(parseSlashArgsResult('FirstName:Alex LastName:Thompson', 'person')).toEqual({
      args: {
        firstName: 'Alex',
        lastName: 'Thompson',
      },
    })
    expect(parseSlashArgsResult('Title:"Review plan" dueDate:2026-05-20', 'task')).toEqual({
      args: {
        title: 'Review plan',
        dueDate: '2026-05-20',
      },
    })
    expect(parseSlashArgsResult('title="Work on Project 2" status="Open" project="Project 2"', 'task')).toEqual({
      args: {
        title: 'Work on Project 2',
        status: 'open',
        project: 'Project 2',
      },
    })
  })

  it('only starts arguments with key colon value and keeps following words in the value', () => {
    expect(parseSlashArgsResult('body:Capture tool design notes project:Client portal', 'note')).toEqual({
      args: {
        body: 'Capture tool design notes',
        project: 'Client portal',
      },
    })
    expect(parseSlashArgsResult('title:Review plan dueDate: 2026-05-20', 'task')).toEqual({
      args: {
        title: 'Review plan dueDate: 2026-05-20',
      },
    })
    expect(parseSlashArgsResult('title:Review plan dueDate:this week urgent:true', 'task')).toEqual({
      args: {
        title: 'Review plan',
        dueDate: 'this week',
        urgent: 'true',
      },
    })
  })

  it('returns user-visible parse errors for unknown and removed parameters', () => {
    expect(parseSlashArgsResult('title:Review plan not_an_arg:bad status:done', 'task').error).toBe('Unknown /task parameter "not_an_arg".')
    expect(parseSlashArgsResult('title:Review transcriptId:standup', 'task').error).toBe('Unknown /task parameter "transcriptId".')
    expect(parseSlashArgsResult('body:Note transcriptId:standup', 'note').error).toBe('Unknown /note parameter "transcriptId".')
    expect(parseSlashArgsResult('body:Note taskId:task_1', 'note').error).toBe('Unknown /note parameter "taskId".')
  })

  it('exposes command signatures for slash autocomplete without deleted commands', () => {
    const signatures = slashCommandDefinitions.map((definition) => definition.signature)

    expect(signatures).toContain('/person firstName:<first> lastName:<last>')
    expect(signatures).toContain('/project name:<name> description:<text> owner:<person> members:<names> parentProjectId:<project>')
    expect(signatures).toContain('/context person:<person> project:<project> task:<task> note:<note> transcript:<transcript> paper:<paper> source:<source> chat:<chat> clear:<true|false>')
    expect(signatures).toContain('/task title:<text> status:<new|open|done> assignees:<names> dueDate:<yyyy-mm-dd|today|tomorrow|this week|weekday> urgent:<true|false> project:<name> parentTaskId:<task>')
    expect(signatures).not.toContain('/help')
    expect(signatures).not.toContain('/tasks <text>')
    expect(signatures).not.toContain('/transcript name:<text> date:<yyyy-mm-dd> project:<project> taskId:<task> participants:<names>')
    expect(signatures).not.toContain('/record')
  })

  it('parses context slash command arguments', () => {
    expect(parseSlashCommand('/context person:Riley project:Telemetry')).toEqual({
      name: 'context',
      args: 'person:Riley project:Telemetry',
    })
    expect(parseSlashArgsResult('person:Riley project:Telemetry', 'context')).toEqual({
      args: {
        person: 'Riley',
        project: 'Telemetry',
      },
    })
    expect(parseSlashArgsResult('chat:chat_260509_130000_0a0a paper:paper_daily', 'context')).toEqual({
      args: {
        chat: 'chat_260509_130000_0a0a',
        paper: 'paper_daily',
      },
    })
  })

  it('keeps urgent in a /task title and does not treat an email as an assignee', () => {
    expect(taskSlashTitle('Fill urgent care form')).toBe('Fill urgent care form')
    expect(taskSlashTitle('Call @bob')).toBe('Call')
    expect(taskSlashTitle('email foo@bar.com')).toBe('email foo@bar.com')
    expect(slashMentionNames('email foo@bar.com')).toEqual([])
    expect(slashMentionNames('Call @bob foo@bar.com @amy')).toEqual(['bob', 'amy'])
    expect(parseSlashArgsResult('Fill urgent care form', 'task').args.title).toBe('Fill urgent care form')
  })
})
