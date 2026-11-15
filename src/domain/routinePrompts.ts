/**
 * Prompt building for scheduled 'prompt' runs. Kept in the domain layer so
 * panels and the routine service share one source of truth.
 */

export type RoutinePromptContext = {
  /** The routine's own prompt text. */
  prompt: string
  /** ISO instant of the run. */
  now: string
  /** Local YYYY-MM-DD for the run. */
  today: string
  /** Local weekday name for the run (e.g. "Monday"). */
  weekday: string
  /** Date policy text (from the official task extractor config). */
  datePolicy?: string
  /** People context text (from the official task extractor config). */
  peopleContext?: string
  /** Serialized workspace query results (today's tasks, overdue items, ...). */
  workspaceContext?: string
}

export function dailyBriefingPrompt(): string {
  return [
    'Write a concise morning briefing in markdown.',
    '',
    'Use the workspace context below to cover:',
    '- Tasks due today, with assignees where known.',
    '- Overdue tasks that need attention, oldest first.',
    '- Urgent tasks regardless of due date.',
    '- A short "suggested focus" section with at most three items.',
    '',
    'Keep it under 300 words. Use headings and bullet lists. Do not invent tasks that are not in the context.',
  ].join('\n')
}

export function buildRoutinePromptText(context: RoutinePromptContext): string {
  const sections = [
    context.prompt.trim(),
    `### Current Date\n- date: ${context.today}\n- weekday: ${context.weekday}\n- timestamp: ${context.now}`,
  ]
  if (context.datePolicy?.trim()) sections.push(`### Date Policy\n${context.datePolicy.trim()}`)
  if (context.peopleContext?.trim()) sections.push(`### People Context\n${context.peopleContext.trim()}`)
  if (context.workspaceContext?.trim()) sections.push(`### Workspace Context\n${context.workspaceContext.trim()}`)
  return sections.join('\n\n')
}

export function routineRunErrorBody(routineName: string, cron: string, error: string): string {
  return [
    `# ${routineName || 'Routine'} run failed`,
    '',
    `- cron: \`${cron}\``,
    `- error: ${error}`,
  ].join('\n')
}
