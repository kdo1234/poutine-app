# Building through an Artifactory cache

One value points every download a build makes at your JFrog Artifactory remote repositories. This is for
developers and CI machines; the app's own runtime downloads have their own setting (Settings → Components →
Download sources, `docs/user-guide.md`). No URL is written in the repository: unset, every tool uses its public
source, so a build works the same without Artifactory.

## Set it up once

1. In Artifactory, make a remote repository for each source below (the default keys are in the table).
2. Put your base URL in the environment, then print the lines for your profile:

   ```bash
   POUTINE_ARTIFACTORY_URL=https://<host>/artifactory npm run artifactory:env -- --shell zsh >> ~/.zshenv
   ```

   On Windows, `--shell powershell` and append to `$PROFILE`. Each line is `export NAME="${NAME:-<url>}"`, so a
   variable you already set (say `npm_config_registry`) is kept; that is how one tool is pointed somewhere else.
3. A different repository key: set `POUTINE_ARTIFACTORY_<NAME>_REPO` before step 2 (names in the table).

A private CA must be trusted by the machine (`NODE_EXTRA_CA_CERTS` for Node tools). `strict-ssl` stays on; do not
turn it off.

## What each variable does

| Ecosystem | Repository (default key) | Variable it sets | Read by |
| --- | --- | --- | --- |
| npm packages | npm remote of registry.npmjs.org (`npm-remote`, `NPM`) | `npm_config_registry` | `npm ci`, `npm run setup` |
| Electron binary | generic remote of github.com (`github-remote`, `GITHUB`) | `ELECTRON_MIRROR` | `npm run deps:rebuild` |
| Playwright browsers | generic remote of cdn.playwright.dev (`playwright-remote`, `PLAYWRIGHT`) | `PLAYWRIGHT_DOWNLOAD_HOST` | `playwright install` |
| Python packages | PyPI remote (`pypi-remote`, `PYPI`) | `UV_DEFAULT_INDEX` | `uv sync`, `uv run` |
| Python builds | the github remote above | `UV_PYTHON_INSTALL_MIRROR` | uv |
| Node archive | generic remote of nodejs.org (`nodejs-remote`, `NODEJS`) | `POUTINE_NODE_DIST` | `scripts/dev/node_pin.py`, `scripts/linux/setup.sh` |
| uv and SwiftLint archives (Linux) | the github remote above | `POUTINE_GITHUB_BASE` | `scripts/linux/setup.sh` |
| Pyodide | generic remote of cdn.jsdelivr.net (`jsdelivr-remote`, `JSDELIVR`) | `POUTINE_PYODIDE_CDN` | `npm run learn:vendor` |
| Hugging Face files | Hugging Face remote (`hf-remote`, `HF`) | `HF_ENDPOINT` | Hugging Face clients |

Every pinned hash and lockfile integrity value still applies: a cache serving different bytes fails the same
check as a bad public download.

## Swift packages

SwiftPM resolves its packages over git, which an Artifactory generic remote does not serve. If you have a git mirror
of github.com that serves `<base>/<org>/<repo>.git`, print the commands that redirect each package to it:

```bash
npm run artifactory:env -- --swift https://<git-mirror>/github
```

Run the printed `swift package config set-mirror` lines once per machine (they write
`~/.swiftpm/configuration/mirrors.json`).

## Known gaps

- `uv.lock` records `files.pythonhosted.org` wheel URLs. `uv sync --locked` through `UV_DEFAULT_INDEX` has not been run
  against a real Artifactory here: check it on your instance first, and if uv downloads from the lock's URLs, allow that
  host or use `uv sync --default-index` with `--no-sources` as your instance needs.
- The Ubuntu `.deb` files and the Swift toolchain archive that `scripts/linux/setup.sh` downloads are not mirrored.
- Not run against a live Artifactory in this change; the mapping is covered by `scripts/lib/artifactory.test.mjs`.
