/** Types for scripts/mutation/modules.mjs (the mutation runner's module list). */
export type MutationModule = {
  id: string
  title: string
  mutate: string[]
  tests: string[]
  threshold: number
  timeoutMinutes: number
}

export const mutationModules: MutationModule[]

export function mutationModule(id: string): MutationModule
