import { describe, expect, it } from 'vitest'
import { stripHeredocs } from './heredocScan.mjs'

describe('stripHeredocs', () => {
  it.each([
    ['plain', "cat <<EOF\nbody\nEOF\nnext", 'cat \nnext'],
    ['quoted delimiter', "cat > f <<'END'\nuntil x; do sleep 1; done\nEND\nls", 'cat > f \nls'],
    ['double quoted', 'cat <<"E"\nx\nE', 'cat \n'],
    ['dash form', 'cat <<-EOF\n\tx\n\tEOF\nrest', 'cat \nrest'],
    ['spaces before the word', 'cat << EOF\nx\nEOF', 'cat \n'],
    ['indented closer with trailing blanks', 'cat <<EOF\nx\n   EOF  \nnext', 'cat \nnext'],
    ['closer at the end of the text', 'cat <<EOF\nx\nEOF', 'cat \n'],
    ['no closer', 'cat <<EOF\nx\nEOFX\n', 'cat <<EOF\nx\nEOFX\n'],
    ['delimiter must repeat exactly', "cat <<'EOF\nx\nEOF", "cat <<'EOF\nx\nEOF"],
    ['two heredocs', 'a <<A\n1\nA\nb <<B\n2\nB\nc', 'a \nb \nc'],
    ['no heredoc', 'echo hi << not', 'echo hi << not'],
  ])('%s', (_name, input, expected) => {
    expect(stripHeredocs(input)).toBe(expected)
  })

  it('answers a long adversarial input without backtracking', () => {
    const blanks = ' '.repeat(50_000)
    expect(stripHeredocs(`cat <<EOF\n${blanks}\n${blanks}x\n${blanks}`)).toContain('<<EOF')
    expect(stripHeredocs(`${'<<-'.repeat(20_000)} x`)).toContain('<<-')
    expect(stripHeredocs(`cat <<EOF${' '.repeat(50_000)}\nbody\nEOF`)).toBe('cat \n')
  })
})
