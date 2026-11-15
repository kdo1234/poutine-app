// The modules `npm run test:mutation` mutates, and the Vitest files that guard each one.
//
// Scoped to the highest-risk logic (see docs/testing-strategy.md "Mutation testing"):
// merge/conflict decisions, person identity, the vault save boundary, FSRS scheduling, the
// read-model persist/partial-index guards, the file-system owners, the self-parent tree, and the
// horizontal-check guards (createdAt, the review-session invariant, the dictation phase). `mutate` entries take
// Stryker's `path:startLine-endLine` form when only part of a file is in scope.
// `threshold` is the break condition: a mutation score below it fails the run.

/** @typedef {{ id: string, title: string, mutate: string[], tests: string[], threshold: number, timeoutMinutes: number }} MutationModule */

/** @type {MutationModule[]} */
export const mutationModules = [
  {
    id: 'merge',
    title: 'Three-way merge / conflict logic',
    mutate: [
      'src/domain/objectThreeWayMerge.ts',
      'src/domain/trackerMirror/mirrorMerge.ts',
    ],
    tests: [
      'src/domain/objectThreeWayMerge.test.ts',
      'src/domain/objectMergeContract.test.ts',
      'src/domain/trackerMirror/mirrorMerge.test.ts',
      'src/services/trackerMirror/mirrorEngine.test.ts',
      'src/domain/teams.test.ts',
      'src/services/vaultSaveBoundary.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'person',
    title: 'Person resolver + merge primitives',
    mutate: [
      'src/domain/personResolver.ts',
      'src/domain/personAutoMerge.ts',
      'src/app/personMergeConvergence.ts',
    ],
    tests: [
      'src/domain/personResolver.test.ts',
      'src/domain/personAutoMerge.test.ts',
      'src/app/personMergeConvergence.test.ts',
      'src/app/usePersonMergeConvergence.test.tsx',
      'src/app/trackerMirrorPeopleLookup.test.ts',
      'src/domain/teams.test.ts',
      'src/app/personMergeConvergence.prop.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'save-boundary',
    title: 'Vault save boundary (compare-before-write, blank-overwrite guard)',
    mutate: [
      'src/services/vaultSaveBoundary.ts',
      'src/services/vaultWritePrecondition.ts',
      'src/services/vaultObjectBaseRevisions.ts',
      // persistWorkspaceObjectMutation: the blank-overwrite guard (an object the vault is not
      // known to hold is created, never written over a file) and the write-hint bookkeeping.
      'src/app/workspaceObjectMutations.ts:150-179',
    ],
    tests: [
      'src/services/vaultSaveBoundary.test.ts',
      'src/services/vaultWritePrecondition.test.ts',
      'src/services/vaultObjectPatch.test.ts',
      'src/app/workspaceObjectMutations.test.ts',
      'src/app/pendingLocalEdits.test.tsx',
      'src/services/vaultSaveBoundary.prop.test.ts',
      'src/services/vaultObjectBaseRevisions.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'fsrs',
    title: 'FSRS scheduling',
    mutate: [
      'src/domain/fsrs.ts',
      'src/domain/cardScheduling.ts',
    ],
    tests: [
      'src/domain/fsrs.test.ts',
      'src/domain/cardScheduling.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'index-guards',
    title: 'Device index writer guards (READ-6)',
    mutate: [
      'src/services/deviceIndex/indexWriter.ts',
      'src/services/deviceIndex/vaultIndexFiles.ts',
      'src/services/readModel/persistedObjectIds.ts',
    ],
    tests: [
      'src/services/deviceIndex/indexWriter.test.ts',
      'src/services/deviceIndex/vaultIndexFiles.test.ts',
      'src/services/deviceIndex/deviceIndexContract.test.ts',
      'src/services/readModel/persistedObjectIds.test.ts',
      'electron/indexService/indexService.test.ts',
      'electron/indexServiceHost.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'fs-owner',
    title: 'File-system owners (repo write lock, atomic write, vault write queue)',
    mutate: [
      'electron/repoWriteLock.ts',
      'electron/atomicWrite.ts',
      'electron/vaultWriteQueue.ts',
    ],
    tests: [
      'electron/repoWriteLock.test.ts',
      'electron/atomicWrite.test.ts',
      'electron/atomicWrite.operations.test.ts',
      'electron/atomicWrite.fsFaults.test.ts',
      'electron/vaultDurableWrite.test.ts',
      'electron/vaultWriteQueue.test.ts',
      'electron/vaultQueueApply.test.ts',
      'electron/syncHelperQueueHold.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 60,
  },
  {
    id: 'tree-owner',
    title: 'Self-parent tree (the shaping owner and the cycle and depth invariant)',
    mutate: [
      'src/domain/selfParentTree.ts',
      'src/domain/selfParentWrite.ts',
    ],
    tests: [
      'src/domain/selfParentTree.test.ts',
      'src/domain/selfParentWrite.test.ts',
      'src/app/projectLocation.test.ts',
      'src/app/localIntegrity.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 45,
  },
  {
    id: 'check-guards',
    title: 'Horizontal-check guards (createdAt, review-session invariant, dictation phase)',
    mutate: [
      // createdAtText, sameCreatedAt and createdAtChangeError. Not the rest of the schema module.
      'src/domain/objectSchemas.ts:145-173',
      // reviewSessionViolation and settle. Not the queue transitions.
      'src/domain/flashcardReviewSession.ts:32-47',
      // reviewSessionStoreViolation and publishReviewSessionState.
      'src/app/reviewSessionStore.ts:54-77',
      // transitionDictationPhase only.
      'src/app/transcriptionState.ts:67-80',
    ],
    tests: [
      'src/domain/objectSchemas.test.ts',
      'src/domain/createdAtChangeGuard.test.ts',
      'src/domain/flashcardReviewSession.test.ts',
      'src/domain/flashcardReviewInvariant.test.ts',
      'src/app/reviewSessionStore.test.ts',
      'src/app/reviewSessionStore.guard.test.ts',
      'src/app/transcriptionState.test.ts',
      'src/app/transcriptionPhase.guard.test.ts',
    ],
    threshold: 80,
    timeoutMinutes: 15,
  },
]

export function mutationModule(id) {
  const found = mutationModules.find((module) => module.id === id)
  if (!found) throw new Error(`Unknown mutation module "${id}". Known: ${mutationModules.map((module) => module.id).join(', ')}`)
  return found
}
