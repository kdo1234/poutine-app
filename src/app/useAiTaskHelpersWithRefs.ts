import { useLayoutEffect } from 'react'
import { useAiTaskHelpers } from './useAiTaskHelpers'

type AiTaskHelpersInput = Parameters<typeof useAiTaskHelpers>[0]
type AiTaskHelpersResult = ReturnType<typeof useAiTaskHelpers>

interface RefBag {
  queryPersonToolForEvalRef: { current: AiTaskHelpersResult['queryPersonToolForEval'] }
  taskEvalAssigneeContextRef: { current: AiTaskHelpersResult['taskEvalAssigneeContext'] }
  taskEvalPeopleToolContextRef: { current: AiTaskHelpersResult['taskEvalPeopleToolContext'] }
  callOfficialTaskExtractorRef: { current: AiTaskHelpersResult['callOfficialTaskExtractor'] }
}

/**
 * Wave 11: calls useAiTaskHelpers then publishes its four ref-mirrored
 * functions onto the supplied ref bag. AppShell no longer needs the four
 * manual `*Ref.current = *Impl` lines after the hook call.
 */
export function useAiTaskHelpersWithRefs(input: AiTaskHelpersInput, refs: RefBag): AiTaskHelpersResult {
  const result = useAiTaskHelpers(input)
  const {
    queryPersonToolForEvalRef,
    taskEvalAssigneeContextRef,
    taskEvalPeopleToolContextRef,
    callOfficialTaskExtractorRef,
  } = refs
  useLayoutEffect(() => {
    queryPersonToolForEvalRef.current = result.queryPersonToolForEval
    taskEvalAssigneeContextRef.current = result.taskEvalAssigneeContext
    taskEvalPeopleToolContextRef.current = result.taskEvalPeopleToolContext
    callOfficialTaskExtractorRef.current = result.callOfficialTaskExtractor
  }, [
    callOfficialTaskExtractorRef,
    queryPersonToolForEvalRef,
    result.callOfficialTaskExtractor,
    result.queryPersonToolForEval,
    result.taskEvalAssigneeContext,
    result.taskEvalPeopleToolContext,
    taskEvalAssigneeContextRef,
    taskEvalPeopleToolContextRef,
  ])
  return result
}
