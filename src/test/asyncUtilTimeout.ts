// Whole-app renders (app shell, object workflows) lazy-load editors and panels; under a
// full parallel run they can take well over the 1 s default to appear. Wait longer
// instead of failing on machine load.
export const ASYNC_UTIL_TIMEOUT_MS = 5000
