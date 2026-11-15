#!/bin/bash
# scripts/dev/pick-gate-commits.sh <list-file> - run inside a worktree before each commit, when no gate of yours is running.
# Cherry-picks, in order, every commit listed in <list-file> (one commit per line, the hash first; '#' lines and
# blank lines are ignored) that the branch lacks. A commit whose change is already on the branch (picked earlier
# under another hash, same subject anywhere on this branch) is skipped.
# A real conflict STOPS the script with exit 1: resolve it, `git add`, `git cherry-pick --continue`, run it again.
# It refuses (exit 2) while a cherry-pick, merge, revert or rebase is in progress or with staged changes, and it
# never skips: a failed pick that is not a conflict is undone (only that pick) and stops the script, so it can
# never discard work in progress.
list=$1
if [ -z "$list" ] || [ ! -f "$list" ]; then
  echo "usage: pick-gate-commits.sh <list-file>" >&2
  exit 64
fi
gitdir=$(git rev-parse --git-dir) || exit 64
for state in CHERRY_PICK_HEAD MERGE_HEAD REVERT_HEAD rebase-merge rebase-apply; do
  if [ -e "$gitdir/$state" ]; then
    echo "pick-gate-commits: refusing: $state is in progress in this worktree; finish or abort it first" >&2
    exit 2
  fi
done
if ! git diff --cached --quiet; then
  echo "pick-gate-commits: refusing: staged changes; commit them, or unstage with 'git reset -q' (keeps the files)" >&2
  exit 2
fi
for c in $(grep -v '^#' "$list" | awk 'NF {print $1}'); do
  git merge-base --is-ancestor "$c" HEAD 2>/dev/null && continue
  subject=$(git log -1 --format=%s "$c")
  git log --format=%s | grep -qxF "$subject" && continue
  if git cherry-pick "$c" >/dev/null 2>&1; then echo "picked $c $subject"; continue; fi
  if [ -n "$(git diff --name-only --diff-filter=U)" ]; then
    echo "CONFLICT picking $c ($subject): resolve it, git add, git cherry-pick --continue, then run this again"
    exit 1
  fi
  # Not a conflict (e.g. it would overwrite uncommitted edits to the same file): undo only this pick and stop.
  [ -e "$gitdir/CHERRY_PICK_HEAD" ] && git cherry-pick --abort >/dev/null 2>&1
  echo "pick-gate-commits: could not pick $c ($subject) without touching uncommitted edits; commit them first, then run this again" >&2
  exit 1
done
echo "gate commits up to date"
