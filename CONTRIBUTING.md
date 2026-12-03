# Contributing

Contributions are licensed under the Apache License, Version 2.0 (see `LICENSE`), the same licence as the
project. There is no contributor licence agreement.

## Sign your commits

We use the [Developer Certificate of Origin 1.1](https://developercertificate.org). By adding a
`Signed-off-by` line to a commit, you certify that you wrote the change or otherwise have the right to submit
it under the project's licence.

Every commit needs that line, with your real name and email:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it for you. To add it to the last commit, run `git commit --amend -s`.

## Before you open a change

`AGENTS.md` holds the repo's working rules, and `docs/testing-strategy.md` describes the tests. Install the
commit hook once in a new clone with `python3 scripts/dev/install_commit_hook.py` (macOS and Linux;
on Windows run it with `python`).
