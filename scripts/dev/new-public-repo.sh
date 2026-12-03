#!/bin/bash
# scripts/dev/new-public-repo.sh - builds a NEW git repo that holds only the tip of this one, for the owner to
# review and publish by hand. The old history (with its secrets and personal data) never reaches it.
#
#   scripts/dev/new-public-repo.sh <target-dir> --commit <rev> --message <text> --email <id+user@users.noreply.github.com> [--name <name>]
#
# The commit has no author name (`-`, or --name) and the email you pass, which must be a GitHub no-reply address:
# git config is never read for it. The new repo's local config keeps the same name and email.
# It exports the commit's tree with `git archive` into <target-dir>, which must not exist yet, drops the
# paths in its config/public-export.json, prunes what the export would otherwise link to or sign with
# (scripts/dev/public-export-prune.mjs), runs gitleaks and the export check (scripts/check-public-export.mjs
# --export), stops on any finding, then makes one commit there. It only reads this repo:
# it adds no remote, pushes nothing and changes nothing here. It prints what it excluded and the next commands.
# The new repo has no hooks: install the commit gate there with python3 scripts/dev/install_commit_hook.py.
# POUTINE_PERSONAL_TEXT=<a name> adds one term to the warning about personal text left in the export.
set -uo pipefail

GITLEAKS=${POUTINE_GITLEAKS_BIN:-gitleaks}

die() { echo "new-public-repo: refused: $*" >&2; exit 2; }
usage='usage: new-public-repo.sh <target-dir> --commit <rev> --message <text> --email <id+user@users.noreply.github.com> [--name <name>]'

target='' rev='' message='' email='' name='-'
while [ $# -gt 0 ]; do
  case "$1" in
    --commit | --message | --email | --name)
      [ $# -ge 2 ] || die "$1 needs a value. $usage"
      [ "$1" != --commit ] || rev=$2
      [ "$1" != --message ] || message=$2
      [ "$1" != --email ] || email=$2
      [ "$1" != --name ] || name=$2
      shift 2
      ;;
    -*)
      die "unknown option $1. $usage"
      ;;
    *)
      [ -z "$target" ] || die "more than one target ($target, $1). $usage"
      target=$1
      shift
      ;;
  esac
done
[ -n "$target" ] || die "no target directory. $usage"
[ -n "$rev" ] || die "name the commit with --commit. $usage"
message_text=$(printf %s "$message" | tr -d ' \t\n')
[ -n "$message_text" ] || die "--message is empty. $usage"
[ -n "$email" ] || die "--email is required: a GitHub no-reply address, never one from git config. $usage"
email_form='^([0-9]+\+)?[A-Za-z0-9][A-Za-z0-9-]*@users\.noreply\.github\.com$'
[[ "$email" =~ $email_form ]] || die "--email must be a GitHub no-reply address (<id>+<user>@users.noreply.github.com). $usage"
name_form='^[^<>[:space:]][^<>]*$'
[[ "$name" =~ $name_form ]] || die "--name must not be empty or hold < or >. $usage"

source_repo=$(git rev-parse --show-toplevel 2>/dev/null) || die "run this inside the source repo"
source_repo=$(cd "$source_repo" && pwd -P)
sha=$(git rev-parse --verify --quiet "$rev^{commit}") || die "$rev is not a commit in $source_repo"
command -v "$GITLEAKS" >/dev/null 2>&1 || die "gitleaks is not installed; nothing can check the export"

[ ! -e "$target" ] && [ ! -L "$target" ] || die "$target already exists; the target must be a new directory"
parent=$(cd "$(dirname "$target")" 2>/dev/null && pwd -P) || die "the parent of $target does not exist"
target_abs=$parent/$(basename "$target")
case "$target_abs/" in
  "$source_repo"/*) die "$target_abs is inside this repo" ;;
esac
common=$(cd "$(git rev-parse --git-common-dir)" && pwd -P)
if [ "$(basename "$common")" = .git ]; then
  case "$target_abs/" in
    "$(dirname "$common")"/*) die "$target_abs is inside this repo's main checkout" ;;
  esac
fi

# Every git command on the new repo runs without the caller's GIT_* (a hook's GIT_DIR would aim it at this repo).
in_target() { env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL -u EMAIL -u GIT_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_COMMON_DIR git -C "$target_abs" "$@"; }

before=$(git rev-parse HEAD; git symbolic-ref -q HEAD; git remote -v; git status --porcelain)
report=$(mktemp "${TMPDIR:-/tmp}/new-public-repo-gitleaks.XXXXXX")
trap 'rm -f "$report" "$report.default.toml"' EXIT
mkdir "$target_abs" || die "could not create $target_abs"

stop() { # a target that failed its check does not stay around looking like a result
  rm -rf "$target_abs"
  echo "new-public-repo: STOPPED: $*" >&2
  exit 1
}

# <sha>^{tree}, not the commit: a tar made from a commit carries its id in a header.
git archive --format=tar "$sha^{tree}" | tar -x -C "$target_abs" || stop "git archive failed"

# What must not ship: the export's own config/public-export.json (only safety-net paths now: tasks and audits).
[ -f "$target_abs/config/public-export.json" ] || stop "the commit has no config/public-export.json"
EXCLUDES=()
while IFS= read -r line; do EXCLUDES+=("$line"); done < <(node -e 'for (const p of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).excludes) console.log(p)' "$target_abs/config/public-export.json")
[ "${#EXCLUDES[@]}" -gt 0 ] || stop "config/public-export.json lists nothing to exclude"

excluded=''
for path in "${EXCLUDES[@]}"; do
  if [ -e "$target_abs/$path" ]; then
    count=$(find "$target_abs/$path" -type f | wc -l | tr -d ' ')
    rm -rf "${target_abs:?}/$path"
    excluded+="  $path ($count files)"$'\n'
  else
    excluded+="  $path (not in this commit)"$'\n'
  fi
done

# The findings print as file, line and rule; --redact keeps every value out of the report as well.
leaks() { # <source dir> [--no-git]
  local args=(detect --no-banner --redact=100 --report-format json --report-path "$report" --source "$1")
  [ "${2:-}" = --no-git ] && args+=(--no-git)
  [ -f "$target_abs/.gitleaks.toml" ] && args+=(--config "$target_abs/.gitleaks.toml")
  "$GITLEAKS" "${args[@]}" >/dev/null 2>&1
}
print_findings() {
  node -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8") || "[]")) console.error(`  ${f.File}:${f.StartLine} ${f.RuleID}`)' "$report" || echo "  (see the gitleaks run: its report could not be read)" >&2
}
# GitHub push protection scans for provider key shapes and the repo's own .gitleaks.toml allowlists do not
# reach it: scan the tree again with the default rules and no allowlist but the vendored upstream paths, and
# stop on any finding but generic-api-key (which push protection does not block).
default_rules_scan() { # <source dir>
  local config="$report.default.toml"
  printf '[extend]\nuseDefault = true\n\n[[allowlists]]\npaths = [\n  %s,\n  %s,\n]\n' \
    "'''(^|/)swift/PoutineGitCore/Sources/Clibgit2/'''" "'''(^|/)swift/PoutineIndexCore/Sources/CSQLite/'''" > "$config"
  : > "$report"
  "$GITLEAKS" detect --no-banner --redact=100 --exit-code 0 --no-git --report-format json --report-path "$report" --config "$config" --source "$1" >/dev/null 2>&1
  local status=$?
  rm -f "$config"
  [ "$status" -eq 0 ] || return 2
  node -e 'const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8") || "[]").filter((x) => x.RuleID !== "generic-api-key"); require("fs").writeFileSync(process.argv[1], JSON.stringify(f)); process.exit(f.length ? 1 : 0)' "$report"
}
node "$target_abs/scripts/dev/public-export-prune.mjs" "$target_abs" || stop "pruning the export failed"
node "$target_abs/scripts/check-public-export.mjs" --export "$target_abs" --source "$source_repo" || stop "the export check failed (above): nothing was committed and $target_abs is gone."
leaks "$target_abs" --no-git || { print_findings; stop "gitleaks found secrets in the export (above), or could not run. Nothing was committed and $target_abs is gone."; }
default_rules_scan "$target_abs" || { print_findings; stop "gitleaks, with its default rules and no repo allowlist, found a provider key shape in the export (above), or could not run. Nothing was committed and $target_abs is gone."; }

# --template= so a global git template adds no hooks; signing off so a global setting cannot ask for a key.
in_target init --quiet --template= --initial-branch=main || stop "git init failed"
in_target config user.name "$name" && in_target config user.email "$email" || stop "git config failed"
in_target add --all --force || stop "git add failed"
in_target -c commit.gpgsign=false commit --quiet --author="$name <$email>" -m "$message" || stop "git commit failed"

[ "$(in_target rev-list --all --count)" = 1 ] || stop "the new repo does not hold exactly one commit"
[ -z "$(in_target remote)" ] || stop "the new repo has a remote"
[ -z "$(in_target rev-parse --verify --quiet HEAD^)" ] || stop "the new commit has a parent"
[ ! -e "$target_abs/.git/objects/info/alternates" ] || stop "the new repo borrows objects"
leaks "$target_abs" || { print_findings; stop "gitleaks found secrets in the new commit (above), or could not run."; }

[ "$before" = "$(git rev-parse HEAD; git symbolic-ref -q HEAD; git remote -v; git status --porcelain)" ] || echo "new-public-repo: WARNING: this repo's HEAD, remotes or status changed during the run; check that nothing else ran here" >&2

echo "New repo: $target_abs"
echo "One commit, $(in_target rev-parse --short HEAD), from $(git rev-parse --short "$sha") here, by $name <$email>. No remote. gitleaks: no findings."
echo
echo "Excluded:"
printf '%s' "$excluded"
# Personal text of whoever runs this (a warning for their eye, not a stop). It is read here, not listed in
# this file, because the file ships. POUTINE_PERSONAL_TEXT adds one more term.
warned=''
full_name=$(id -F 2>/dev/null || true)
# Git bash rewrites HOME to a /d/... path. The export still contains the Windows spelling.
windows_home=''
if command -v cygpath >/dev/null 2>&1; then
  windows_home=$(cygpath -w "$HOME" 2>/dev/null || true)
fi
for term in "$HOME" "$windows_home" "$(git config user.email || true)" "$full_name" "${full_name%% *}" "${POUTINE_PERSONAL_TEXT:-}"; do
  [ "${#term}" -ge 3 ] || continue
  hits=$(cd "$target_abs" && grep -rnIFw --exclude-dir=.git -e "$term" . 2>/dev/null | cut -d: -f1,2 | head -20)
  [ -z "$hits" ] || warned+="$hits"$'\n'
done
if [ -n "$warned" ]; then
  echo
  echo "WARNING: personal text still in the export (file:line, at most 20 per term). Fix it in this repo and rebuild before you publish:"
  printf '%s' "$warned" | sed 's/^/  /'
fi
cat <<NEXT

Next, by hand. This script runs none of them:
  cd $target_abs
  npm ci && npx tsc -b
  python3 scripts/dev/install_commit_hook.py    # .git/hooks is empty here: this installs the commit gate
  # review the tree; then create the new, empty GitHub repo yourself and run:
  git remote add origin <the new repo URL>
  git push -u origin main
NEXT
