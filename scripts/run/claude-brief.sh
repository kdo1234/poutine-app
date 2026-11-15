#!/bin/sh
# claude-brief.sh <unit> [<previous unit>] — writes brief.md in the unit's task folder (runlib.Run.task) for a task agent: the task rules,
# the unit section from `unit.py brief` (any id of plan/units.tsv: a plan item, a part with its own and its sibling parts'
# scopes, or a side batch with the item.md in its task folder), the plan slice path (not for a side batch), the code map, the previous
# unit's handoff and the preflight notes.
# Run state: POUTINE_RUN_DIR and the repo POUTINE_REPO, with the hard-coded defaults of runlib.py (hooks load no
# shell profile), as run-check.py where prints them. The layout check runs first and stops it on old state.
set -eu
usage="usage: claude-brief.sh <unit id> [<previous unit id>]"
for a in "$@"; do
  case $a in
    -h|--help) echo "$usage"; exit 0;;
    -*) echo "claude-brief.sh: unknown option or path starting with '-': $a (see --help)" >&2; exit 2;;
  esac
done
[ $# -ge 1 ] && [ $# -le 2 ] || { echo "claude-brief.sh: $usage" >&2; exit 2; }
id=$1; prev=${2:-}
HERE=$(cd "$(dirname "$0")" && pwd)
PY=/opt/homebrew/bin/python3; [ -x "$PY" ] || PY=python3
where=$("$PY" "$HERE/run-check.py" where)
RUN=$(printf '%s\n' "$where" | sed -n 's/^run dir //p'); REPO=$(printf '%s\n' "$where" | sed -n 's/^repo //p')
"$PY" "$HERE/run-check.py" layout >/dev/null
PLAN=$RUN/plan/grokbot-plan-v4-compact.txt; TASKS=$RUN/tasks; T=$TASKS/$id
g(){ git -C "$REPO" "$@"; }
scope=$("$PY" "$HERE/unit.py" brief "$id") || exit 2
sid=$(printf '%s\n' "$scope" | sed -n '1s/^slice: //p')
slice=$T/item.md
if [ "$sid" != - ]; then
  out=$("$PY" "$HERE/plan-slice.py" "$PLAN" "$sid" 2>&1) || { echo "slicer failed: $out" >&2; exit 1; }
  slice=$(printf '%s\n' "$out" | grep -o '/[^ ]*\.txt' | tail -1)
  [ -s "$slice" ] || { echo "no slice: $out" >&2; exit 1; }
fi
mkdir -p "$T"
cm=$T/codemap.md
cmid=$sid; [ "$sid" = - ] && cmid=$id
"$PY" "$HERE/codemap.py" "$cmid" "$slice" "$REPO" "$cm" 4096 >/dev/null 2>&1 || cm=""
DONESET=" $(tr '\n\t' '  ' < "$RUN/plan/plan-done-grandfathered.txt") $(g log 3d17fb5e6..HEAD --format='%(trailers:key=Plan-Item-Done,valueonly,separator=%x20)' | tr '\n' ' ') "
f=$T/brief.md
{
echo "# Item $id brief (Claude Code run of the v4 plan, $(date '+%F %T %Z'))"
echo; cat "$RUN/rules/task-rules.md"; echo; echo "# Item $id"
echo "Repo $REPO, branch $(g rev-parse --abbrev-ref HEAD) (never push). Python is $PY."
echo "DONE ITEMS:$(printf '%s' "$DONESET" | tr -s ' ')"
[ -s "$RUN/plan/plan-skipped.txt" ] && echo "SKIPPED ITEMS: $(cut -f1,3 "$RUN/plan/plan-skipped.txt" | tr '\t\n' ': ' | cut -c1-800)"
echo "RECENT COMMITS:"; g log -12 --format='  %h %s | %(trailers:key=Plan-Item,key=Plan-Item-Done,valueonly,separator=%x2C)'
echo "TREE: $([ -z "$(g status --porcelain)" ] && echo clean || echo "NOT clean: $(g status --porcelain | head -20 | tr '\n' ';')")"
echo; printf '%s\n' "$scope" | sed 1d
[ "$sid" != - ] && { echo; echo "PLAN SLICE for item $sid: $slice ($(wc -c < "$slice" | tr -d ' ') bytes). Search it for the item's line (\"  $sid. \") and the spec sections it names; read only those ranges. For anything missing read $PLAN and $RUN/plan/grokbot-plan-v4-reference.txt (the full plan wins)."; }
case " 38.1 71 89 86 102 104 " in *" $id "*) echo "Item $id ends its tier: after it do the phase-end gate and commit (STANDING RULE S5 in the plan).";; esac
[ -n "$prev" ] && [ -s "$TASKS/$prev/handoff.md" ] && { echo; echo "NOTES FROM THE PREVIOUS ITEM ($prev):"; head -c 3000 "$TASKS/$prev/handoff.md"; echo; }
[ -n "$cm" ] && [ -s "$cm" ] && { echo; echo "CODE MAP (hints only, generated from plan text and git grep):"; cat "$cm"; }
pf=$T/preflight.md
[ -s "$pf" ] && { echo; echo "PREFLIGHT NOTES (a reviewer checked this item against HEAD before you started; verify, the plan text wins):"; cat "$pf"; }
} | fold -s -w 120 > "$f"   # WF-BRIEF: short lines keep an 80-line read of the brief under ~8 KB
echo "$f"
