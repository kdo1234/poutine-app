/**
 * Appends `task` to a fire-and-forget write queue: it starts once the task before it has
 * settled. Nothing awaits such a queue, so a failed task is reported through `onError` and
 * the returned tail never rejects (a rejection left on it would be unhandled).
 */
export async function enqueueSerialWrite(
  tail: Promise<void>,
  task: () => Promise<void>,
  onError: (error: unknown) => void,
): Promise<void> {
  try {
    await tail
    await task()
  } catch (error: unknown) {
    onError(error);
  }
}
