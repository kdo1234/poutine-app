# Coding-agent driver

Claude Code, GitHub Copilot, and OpenAI Codex share one row of `src/domain/harnessRegistry.ts`: the label, the desktop hosts, and the sandbox (`seatbelt`, `codex-native`, or `none`). `src/domain/codingAgentHarness.ts` reads that row and owns the prompt and the readiness check. The sandbox is a capability of the driver. It is not a check that the process is running on Darwin.

The Mac app runs all three. Claude Code stays inside the macOS sandbox. Copilot and Codex run as the user's own CLIs (their home, login, history, and telemetry). The Windows branch of the descriptor allows only Codex, whose sandbox is its own. Claude Code and Copilot stay unavailable on Windows until a Windows sandbox exists. That branch is unit-tested by passing `platform: 'win32'` into the runs layer. It is not a claim that Codex runs on Windows.

## Readiness

`codingAgentReadiness` answers ready, unavailable, not-installed, signed-out, or unsandboxed, in that order. A run starts only from ready, and the runs layer checks this before it opens MCP.

- Installed means the pinned SDK binary resolves (`codingAgentBinaryInstalled`). Production passes that probe into `createCodingAgentRuns`.
- Signed out blocks only when a probe says so (`signedIn` in `electron/codingAgentSignIn.ts`). Claude Code is signed out with no saved token and no environment login. Codex is signed out when `codex login status` says so and no API key is exported. Copilot asks `getAuthStatus` on the client the drive already starts. Unknown sign-in does not block.
- Claude Code also needs its sandbox opener. The opener itself still refuses a non-Mac host.

The renderer preflight calls the same function. It does not read `process.platform` (APP-3). When the bridge is missing, the host is `other` and the Mac-desktop sentence is unchanged. A simulated Windows host is an optional argument for tests. The real Windows gate is the runs layer until the desktop shell reports the host (R10b).

## Sign-in

Settings → Coding agents (`CodingAgentsSettings`) shows each agent's state over set-only IPC: a token or a code goes to main, and only states, variable names and login names come back (SEC-1). The owner is `electron/codingAgentSignIn.ts`; `electron/codingAgentSignInHost.ts` wires the binaries.

- **Claude Code.** The sandbox cannot read the Keychain, so a `claude auth login` login never reaches a run. Sign in runs the bundled `claude setup-token` on the sandbox helper's `pty` stage (`mac/SandboxHelper` `PseudoTerminal.swift`: one program of the runtime directory on a 1000-column pseudo-terminal, exactly the environment it is given, a wall-time limit; it is not the sandbox and `run` is unchanged). The CLI's home, config and temp folders are a scratch folder and `BROWSER` is a no-op. Main reads the authorize URL from the terminal bytes (`electron/claudeSetupToken.ts`), opens it through the external-open owner only on a Claude sign-in host, writes the pasted code and then Enter, and saves the `sk-ant-oat01-` token it prints in the secret store (`codingAgentToken_claude-code`). Cancel, a closed window, or a time limit stops the helper by its pid. Each run gets the token as `CLAUDE_CODE_OAUTH_TOKEN` unless an environment login is exported, and the sandbox launch moves it to the owner-only env file, never argv (SEC-4).
- **GitHub Copilot.** A GitHub token saved in Settings (`codingAgentToken_copilot`) reaches each run as `COPILOT_GITHUB_TOKEN` unless that variable is exported. The status is `getAuthStatus` on a client started with the run's environment, so the user's own CLI or `gh` login still counts.
- **OpenAI Codex.** The user's own CLI login. Sign in runs the bundled `codex login` (its own browser sign-in and local callback, up to 10 minutes, cancellable), the status is `codex login status`, and Sign out is `codex logout` after a native question. Poutine never edits `~/.codex/config.toml`.

## Claude Code's network

Claude Code runs in the helper's Claude profile (`mac/SandboxHelper` `SandboxProfile.swift`, SEC-3). It may open TCP to loopback on two ports and no others: the CONNECT proxy's (`--local-port`, `electron/claudeConnectProxy.ts`), the only path to the model host, and the run's own MCP server's (`--mcp-port`, `electron/codingAgentMcp.ts`), which serves the chat tools and every added server's endpoint on that one port. `electron/claudeSandboxLaunch.ts` takes the port from the run's MCP URL, refuses a URL that is not http on a loopback host with a port, and sets `NO_PROXY` to that URL's host plus the loopback host name. The CLI matches `NO_PROXY` on the URL's host as written: with only the host name it sends the MCP request to the proxy, which refuses loopback, and the server shows as failed. The bearer token stays in the owner-only `--mcp-config` file, never in argv.

## What a turn sends

Sessions are never resumed. Every turn sends the system text and the whole conversation (`codingAgentPrompt`). There is no last-message resume and no context-update shim. A `/model` switch onto one of these agents sets `sessionDropped` and the note `(new <label> session)` on the divider metadata. The chat turn stays "This chat now uses …".

Attachments are not copied into the prompt: no name, text, image, or path, and no SDK image input. The MCP tools that read attachments are item 103. The prompt does not tell the agent to call one.

## What this driver does not do

- A second revert-run component. History and the run log both use `src/components/AgentRunRevertAction.tsx`, which calls `revertAgentRunWithConfirmation`.
- A Darwin-only refusal that would block Codex on Windows. Host and sandbox come from the descriptor.
- `resumeThread`, a session id, or a private CLI home. Copilot and Codex use the user's own CLI home. A junction or copy of that home has no site.
- A second host or sandbox table. Labels, desktop hosts and the sandbox live in `src/domain/harnessRegistry.ts`. This module reads that row.
