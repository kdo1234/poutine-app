/**
 * Hybrid "thinking" models (Qwen3, Qwen3.5) can emit a `<think>…</think>`
 * reasoning block before the answer. The iPhone MLX bridge already turns
 * thinking off in the chat template and strips it natively
 * (MobileModelThinkingOutput.swift); this is the renderer-side guard so chat
 * bubbles and the task-extraction YAML parser never see reasoning text.
 */
const open = '<think>'
const close = '</think>'

export function stripModelThinking(text: string): string {
  let remaining = text
  // The template may have opened the block in the prompt: everything before a
  // leading, unmatched "</think>" is reasoning.
  const firstClose = remaining.indexOf(close)
  const firstOpen = remaining.indexOf(open)
  if (firstClose >= 0 && (firstOpen < 0 || firstOpen > firstClose)) remaining = remaining.slice(firstClose + close.length)
  let output = ''
  for (let start = remaining.indexOf(open); start >= 0; start = remaining.indexOf(open)) {
    output += remaining.slice(0, start)
    const end = remaining.indexOf(close, start + open.length)
    // Unterminated: the budget ran out mid-thought, nothing after it is an answer.
    remaining = end < 0 ? '' : remaining.slice(end + close.length)
  }
  output += remaining
  // Drop only the whitespace that separated a removed block from the answer.
  return output === text ? text : output.replace(/^\s+/, '')
}
