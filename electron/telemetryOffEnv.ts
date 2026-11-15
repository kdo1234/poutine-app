/**
 * PROD-1 / SEC-10: no internal child main starts sends usage telemetry. Merged into the
 * environment of the Python tools (MLX's `mlx_lm.server`, MLX Whisper and
 * their Hugging Face downloads), of Poutine's other internal children and of
 * Claude Code: `DO_NOT_TRACK` and `DISABLE_TELEMETRY` are the generic
 * opt-outs, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` turns off Claude Code's
 * telemetry, error reporting and update checks. GitHub Copilot and OpenAI
 * Codex run as the user's own CLIs with their own telemetry settings
 * (`userCodingAgentCliEnv`, electron/codingAgentEnv.ts).
 */
export const telemetryOffEnv: Readonly<Record<string, string>> = {
  HF_HUB_DISABLE_TELEMETRY: '1',
  DO_NOT_TRACK: '1',
  DISABLE_TELEMETRY: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}

export function withTelemetryOff<Env extends Record<string, string | undefined>>(env: Env): Env & typeof telemetryOffEnv {
  return { ...env, ...telemetryOffEnv }
}
