# Testing the coding agents by hand

Poutine chat runs three coding agents on a Mac: **Claude Code**, **GitHub Copilot** and **OpenAI Codex**
(`src/domain/harnessRegistry.ts`). The app bundles a pinned binary for each one (`electron/codingAgentBinaries.ts`),
and each one signs in from **Settings → Coding agents**. Grok is not a coding agent in the app (see the end).

## 1. Preflight (one command)

```bash
node scripts/dev/coding-agent-preflight.mjs
```

It prints PASS, WARN or FAIL for each bundled binary and each login it can see, and each line says how to fix it. It
cannot read the app's secret store, so a token saved in Settings shows as WARN here. Add `--live` to also send a
one-word prompt through the bundled Claude Code and Copilot binaries.

| Line | Fix |
| --- | --- |
| `claude login` WARN | Sign in from Settings (step 2). Claude Code runs inside the macOS sandbox, which cannot read the Keychain login `claude auth login` saves |
| `copilot login` WARN | Save a GitHub token with Copilot access in Settings (step 2), or `gh auth login` |
| `copilot live prompt` with "Authorization error" | the account has no active Copilot plan (`gh api /copilot_internal/user` shows `access_type_sku`, for example `subscription_ended`): turn Copilot on, or sign up for Copilot Free, at github.com/settings/copilot. Otherwise the login is stale: save a new token in Settings |
| `codex login` WARN | Sign in from Settings (step 2) |
| a binary is missing | `npm install` |

## 2. Start the app and sign in

```bash
npm run dev
```

`npm run dev:status` shows this checkout's app. Open **Settings → Coding agents**. Each row reads Signed in as …,
Signed out or Unknown.

- **Claude Code:** choose **Sign in**. Claude's sign-in page opens in your browser. Sign in, copy the code the page
  shows, paste it into **Paste the code from the browser** and choose **Submit code**. The row then reads "Signed in
  with a token saved in Poutine". **Paste a token** takes a token from `claude setup-token` instead.
- **GitHub Copilot:** the row reads "Signed in as <your login>" when your own Copilot CLI or `gh` login works.
  Otherwise choose **Get a token**, create a fine-grained token with the Copilot Requests account permission on the GitHub page it opens, paste it into **GitHub token** and choose **Save token**.
- **OpenAI Codex:** choose **Sign in** and finish in the browser that opens. The row then reads "Signed in with ChatGPT"
  (or "Signed in" for an API key login).

A login variable you exported before `npm run dev` (`CLAUDE_CODE_OAUTH_TOKEN`, `GH_TOKEN`, `OPENAI_API_KEY`) is used
first, and the row names it.

## 3. The test script (do it once per agent)

In chat, pick **Claude Code**, then **GitHub Copilot**, in the model picker, and send each prompt in a new chat:

1. **Answers at all:** `Reply with the word ready.` You get a streamed reply and no "not signed in" error.
2. **Read tools:** `List my three most recent tasks.` The agent calls Poutine's read tools, and the reply names real
   tasks.
3. **Write approval, Deny:** `Create a task called "agent test".` An approval shows the tool, the target and a diff.
   Choose **Deny**. No task is created.
4. **Write approval, Approve:** send the same prompt again and choose **Approve**. The task appears.
5. **Stop:** send `Count slowly to 200, one number per line.` and press Stop. The run ends at once with no hang.

Pass means each step shows exactly what it says. When a step fails, note the agent, the step and the error text.
The app log is `.codex/run/app.log`.

## Grok

Grok is not in `harnessRegistry.ts`, so chat cannot run Grok as a coding agent. You can still chat with a Grok model
as an **OpenAI-compatible** provider (base URL `https://api.x.ai/v1` and your xAI API key). That tests plain chat,
not a coding agent. Adding Grok as a fourth coding agent would be a new feature.
