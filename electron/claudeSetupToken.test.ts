import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeSetupTokenFailure, claudeSetupTokenLaunch, claudeSetupTokenResult, claudeSignInUrl, terminalText } from './claudeSetupToken'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const ESC = '\u001b'
const BEL = '\u0007'
const authorize = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code'
  + '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference'
  + '&code_challenge=AlwrwK1pvwaZNYs5oPITb4Ts6Prxv6RgIbfb1BXbGuM&code_challenge_method=S256&state=mkWuuZZFR1A8eWFmfUHgkuzbRVgpHnQUIVt2pYn6yck'
const token = `sk-ant-oat01-${'A1b2_C3d4-'.repeat(9)}AA`

/** The bytes `claude setup-token` wrote on the helper's terminal (v2.1.306), with its styling and terminal queries. */
const welcome = `${ESC}7${ESC}[r${ESC}8${ESC}[?25h${ESC}[?25l${ESC}[?2004h${ESC}[38;5;174mWelcome${ESC}[9Gto${ESC}[12GClaude${ESC}[19GCode${ESC}[39m\r\r\n`
  + `${ESC}[>0q${ESC}[?u${ESC}]7501;?${BEL}${ESC}[c${ESC}[2G${ESC}[38;5;231m·${ESC}[4G${ESC}[39mOpening${ESC}[12Gbrowser${ESC}[20Gto${ESC}[23Gsign${ESC}[28Gin…\r\r\n`
  + `${ESC}[38;5;246mBrowser didn't open? Use the url below to sign in (c to copy)${ESC}[39m\r\r\n`
const link = `${ESC}]8;id=1t61iyj;${authorize}${BEL}${ESC}[38;5;246m${authorize.slice(0, 80)}${ESC}[39m${ESC}]8;;${BEL}\r\r\n`
  + `${ESC}[2GPaste${ESC}[8Gcode${ESC}[13Ghere${ESC}[18Gif${ESC}[21Gprompted${ESC}[30G>\r\r\n`

describe('claude setup-token on a terminal (electron/claudeSetupToken.ts)', () => {
  it('reads the text through the styling: each escape is a gap, carriage returns go', () => {
    expect(terminalText(welcome).replace(/\s+/gu, ' ')).toContain('Welcome to Claude Code')
    expect(terminalText(link)).not.toContain(ESC)
    expect(terminalText(link)).not.toContain('\r')
  })

  it('finds the authorize URL in the OSC-8 link, only once the CLI printed it', () => {
    expect(claudeSignInUrl(welcome)).toBeNull()
    expect(claudeSignInUrl(welcome + link)).toBe(new URL(authorize).toString())
    // A link split across two reads is found once both halves arrived.
    const whole = welcome + link
    const cut = whole.indexOf('code_challenge=')
    expect(claudeSignInUrl(whole.slice(0, cut))).toBeNull()
  })

  it('falls back to a plain URL, and never opens a page outside the Claude sign-in hosts', () => {
    expect(claudeSignInUrl(`Visit ${ESC}[1m${authorize}${ESC}[22m\r\n`)).toBe(new URL(authorize).toString())
    for (const bad of [
      authorize.replace('https://claude.com', 'https://claude.com.evil.example'),
      authorize.replace('https://', 'http://'),
      'https://claude.com/download',
      'file:///etc/passwd',
    ]) {
      expect(claudeSignInUrl(`${ESC}]8;;${bad}${BEL}x${ESC}]8;;${BEL} ${bad}`)).toBeNull()
    }
  })

  it('reads the token printed after the code through its colour codes, and nothing before it', () => {
    const printed = `${ESC}[2G${ESC}[32m✓${ESC}[39m Long-lived authentication token created successfully!\r\r\n\r\r\n`
      + `${ESC}[2GYour OAuth token (valid for 1 year):\r\r\n${ESC}[2G${ESC}[38;5;220m${token}${ESC}[39m\r\r\n`
      + `${ESC}[2G${ESC}[2mStore this token securely. You won't be able to see it again.${ESC}[22m\r\r\n`
      + `${ESC}[2G${ESC}[2mUse this token by setting: export CLAUDE_CODE_OAUTH_TOKEN=<token>${ESC}[22m\r\r\n`
    expect(claudeSetupTokenResult(welcome + link)).toBeNull()
    expect(claudeSetupTokenResult(printed)).toBe(token)
    expect(claudeSetupTokenResult(`${ESC}[38;5;220m${token}${ESC}[39mStore`)).toBe(token)
  })

  it('names the CLI\'s error line without anything token-shaped', () => {
    expect(claudeSetupTokenFailure(welcome + link)).toBeNull()
    expect(claudeSetupTokenFailure(`${ESC}[31mOAuth error: Request failed with status code 400${ESC}[39m${ESC}[2GPress Enter to retry.\r\n`)).toBe('OAuth error: Request failed with status code 400')
    expect(claudeSetupTokenFailure(`Error: request failed for ${token}\r\n`)).toBe('Error: request failed for [token]')
  })

  it('runs setup-token on the helper\'s pty stage with its home in scratch and every secret off argv', () => {
    const scratch = temp.make('poutine-claude-sign-in-')
    const proxy = 'http://user:proxy-password@proxy.example:8080'
    if (process.platform !== 'darwin') {
      expect(() => claudeSetupTokenLaunch({
        helper: '/opt/PoutineSandboxHelper',
        binary: '/opt/sdk/claude-darwin-arm64/claude',
        scratch,
        env: { LANG: 'en_CA.UTF-8' },
        wallSeconds: 900,
      })).toThrow(/not available on this device/u)
      return
    }
    const launch = claudeSetupTokenLaunch({
      helper: '/opt/PoutineSandboxHelper',
      binary: '/opt/sdk/claude-darwin-arm64/claude',
      scratch,
      env: { LANG: 'en_CA.UTF-8', HTTPS_PROXY: proxy, NODE_EXTRA_CA_CERTS: '/etc/company.pem', http_proxy: proxy },
      wallSeconds: 900,
    })
    expect(launch.file).toBe('/opt/PoutineSandboxHelper')
    expect(launch.cwd).toBe(scratch)
    expect(launch.args.slice(0, 7)).toEqual(['pty', '--runtime', '/opt/sdk/claude-darwin-arm64', '--scratch', scratch, '--wall-seconds', '900'])
    expect(launch.args.slice(-3)).toEqual(['--', '/opt/sdk/claude-darwin-arm64/claude', 'setup-token'])
    const envArgs = launch.args.filter((_item, index) => launch.args[index - 1] === '--env')
    expect(envArgs).toEqual(expect.arrayContaining([
      `HOME=${scratch}`, `CLAUDE_CONFIG_DIR=${scratch}`, `CLAUDE_CODE_TMPDIR=${scratch}`, `TMPDIR=${scratch}`,
      'BROWSER=/usr/bin/true', 'TERM=xterm-256color', 'LANG=en_CA.UTF-8', 'NODE_EXTRA_CA_CERTS=/etc/company.pem',
    ]))
    expect(launch.args.join(' ')).not.toContain('proxy-password')
    const envFile = launch.args[launch.args.indexOf('--env-file') + 1] ?? ''
    expect(envFile).toBe(join(scratch, 'secret-env.json'))
    expect(JSON.parse(readFileSync(envFile, 'utf8'))).toEqual({ HTTPS_PROXY: proxy })
  })
})
