// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  championTaskEvalAttempt,
  scoreTaskExtraction,
  taskEvalCandidateBeatsChampion,
  taskEvalFinalistThatBeatsChampion,
  taskEvalStatusKeepsChampionAttemptId,
} from './taskEvalHelpers'
import type { TaskExtractionEvalAttempt } from '../app/types'

const judged = { id: 1, rawActual: '[]', actual: [], parseStatus: 'parsed', ...scoreTaskExtraction([], []) }

function attempt(overrides: Partial<TaskExtractionEvalAttempt>): TaskExtractionEvalAttempt {
  return {
    id: '0.1',
    promptRequestKind: 'initial',
    promptRequest: 'request',
    extractorPrompt: 'p'.repeat(80),
    promptLength: 80,
    generation: 0,
    candidate: 1,
    candidateStatus: 'validated',
    champion: false,
    accuracy: 0.5,
    precision: 0.5,
    recall: 0.4,
    f1: 0.5,
    confusion: { expectedTasks: 0, extractedTasks: 0, matchedTasks: 0, missingTasks: 0, extraTasks: 0 },
    fieldAccuracy: { title: 1, assignees: 1, dueDate: 1, urgent: 1 },
    caseCount: 1,
    generatedAt: '2026-05-15T00:00:00.000Z',
    results: [judged],
    ...overrides,
  }
}

describe('EVAL-1 resume champion', () => {
  it('a Selected status whose winner beat on recall resumes as that attempt, not the higher-accuracy one', () => {
    const higherAccuracy = attempt({ id: '0.1', accuracy: 0.5, recall: 0.4, promptLength: 80 })
    const recallWinner = attempt({
      id: '1.1',
      generation: 1,
      accuracy: higherAccuracy.accuracy - 0.002,
      recall: higherAccuracy.recall + 0.5,
      promptLength: 200,
      extractorPrompt: 'q'.repeat(200),
    })

    expect(Math.abs(recallWinner.accuracy - higherAccuracy.accuracy)).toBeLessThanOrEqual(0.0025)
    expect(recallWinner.accuracy).toBeLessThan(higherAccuracy.accuracy)
    expect(taskEvalCandidateBeatsChampion(recallWinner, higherAccuracy)).toBe(true)
    expect(championTaskEvalAttempt([higherAccuracy, recallWinner])?.id).toBe(higherAccuracy.id)

    const selectedStatus = `Selected ${recallWinner.id}`
    const fileStatus = `Generation 1/2. Selected prompt: ${recallWinner.id} at 49.8%`
    expect(taskEvalStatusKeepsChampionAttemptId(selectedStatus)).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId(fileStatus)).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId(`Kept selected prompt ${recallWinner.id}`)).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId(`Generation 1/2: candidate generation failed; kept selected prompt ${recallWinner.id}`)).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId('Validating baseline prompt.')).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId(`Baseline validated: ${recallWinner.id} at 49.8%`)).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId('Stopped. Last selected prompt: 1.1')).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId('Complete. Champion: 1.1')).toBe(true)
    expect(taskEvalStatusKeepsChampionAttemptId('Screening candidates.')).toBe(false)

    const persistedId = taskEvalStatusKeepsChampionAttemptId(fileStatus) ? recallWinner.id : undefined
    const generationId = taskEvalStatusKeepsChampionAttemptId(selectedStatus) ? recallWinner.id : undefined
    expect(championTaskEvalAttempt([higherAccuracy, recallWinner], generationId ?? persistedId)?.id).toBe(recallWinner.id)
  })

  it('considers every validated finalist, not only the accuracy leader', () => {
    const champion = attempt({ id: '0.1', accuracy: 0.5, recall: 0.4, promptLength: 80 })
    const accuracyLeader = attempt({
      id: '1.1',
      generation: 1,
      accuracy: 0.49,
      recall: 0.9,
      promptLength: 40,
      extractorPrompt: 'a'.repeat(40),
    })
    const recallFinalist = attempt({
      id: '1.2',
      generation: 1,
      candidate: 2,
      accuracy: champion.accuracy + 0.001,
      recall: champion.recall + 0.2,
      promptLength: 120,
      extractorPrompt: 'b'.repeat(120),
    })
    expect(taskEvalCandidateBeatsChampion(accuracyLeader, champion)).toBe(false)
    expect(taskEvalCandidateBeatsChampion(recallFinalist, champion)).toBe(true)
    expect(taskEvalFinalistThatBeatsChampion([accuracyLeader, recallFinalist], champion)?.id).toBe('1.2')
  })
})
