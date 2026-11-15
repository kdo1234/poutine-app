import { createContext, useContext } from 'react'

/**
 * Code-cloze auto-grading (docs/learn-module-design.md §6): runs a learner's
 * code for a concept's exercise and reports pass/fail. The real
 * implementation needs the Pyodide kernel (`src/learn/kernel/`, a separate
 * lane's territory per the design doc's lane table) — this app lane only
 * owns the *interface* and a default that says so. The runtime lane (or a
 * later integration slice) supplies the real grader via
 * `LearnCodeGraderProvider`; until then every code card in review shows
 * "Python not available yet" and the learner can still reveal + self-grade.
 */
export type LearnCodeGrader = (
  slug: string,
  exerciseId: string,
  learnerCode: string,
) => Promise<{ passed: boolean; message?: string }>

const defaultLearnCodeGrader: LearnCodeGrader = () => Promise.resolve({
  passed: false,
  message: 'Python not available yet',
})

const LearnCodeGraderContext = createContext<LearnCodeGrader>(defaultLearnCodeGrader)

export function useLearnCodeGrader(): LearnCodeGrader {
  return useContext(LearnCodeGraderContext)
}

export const LearnCodeGraderProvider = LearnCodeGraderContext.Provider
