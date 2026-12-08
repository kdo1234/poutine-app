# Poutine

A Mac-first app for vault-backed chats, people, projects, tasks, notes, transcripts, search, dictation and model-assisted workflows. It runs on Electron on the Mac and through Capacitor on iOS. Vault files are the source of truth.

## Build and run (Mac)

You need:

- macOS with **Xcode** and its command-line tools (`xcode-select --install`): the app's Mac helpers are built with Swift.
- **Node 24.22.0** (the version in `.nvmrc`), for example `nvm install && nvm use`.

Then, in this folder:

1. Install the dependencies:

   ```bash
   npm run setup
   ```

   Behind a JFrog Artifactory cache? Set one URL and every download (npm, Electron, uv, Node, Pyodide) uses it: see [docs/artifactory.md](docs/artifactory.md).

2. Run the app (it builds what it needs and opens the window):

   ```bash
   npm run dev
   ```

   The first run downloads a few large files and takes a few minutes. `npm run dev:stop` stops it.

3. Build a Mac app you can open from Finder (it lands in `dist/mac-arm64/Poutine.app` on Apple silicon):

   ```bash
   npm run package:mac
   ```

   This builds only the Mac app: nothing for iPhone, iPad or Watch.

`npm test` runs the tests.

## Docs

- [User Guide](docs/user-guide.md): what the app does and how to use it. The app shows it in its **Docs** tab.
- [Technical Guide](docs/technical-guide.md): the architecture and its principles.
- [Agent rules](AGENTS.md): the rules for anyone working in this repo with an agent.
- [Docs index](docs/README.md): every doc and what it owns.

## License

Apache License 2.0. Copyright 2026 Poutine. The Developer Certificate of Origin is in CONTRIBUTING.md.
