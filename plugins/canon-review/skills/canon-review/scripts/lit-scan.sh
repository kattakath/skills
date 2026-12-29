# GENERATED from plugins/ci-watch/scripts/lit-scan.sh by scripts/build-index.py; edit that file, not this one.
# shellcheck shell=bash
# THE client-literal scan, sourced (never run). Callers: ci-watch's scripts/ci-gates, and
# canon-review's scripts/scan.sh through a GENERATED copy (scripts/build-index.py DERIVED; edit
# this file, never the copy). One home, so the two gates cannot drift apart again: before this
# file, canon-review's copy missed merge resolutions (no --remerge-diff) and read an unmarked
# empty list as "skipped" (fleet audit iteration 2, d3a-04).
#
# The caller must run with `set -o pipefail`: a git failure inside a pipeline must not read as
# zero matches. Counts only: no pattern and no matched text is ever printed.

# lit_path: the list's path ($CI_LAND_LITERALS, else ${XDG_CONFIG_HOME:-~/.config}/ci-land/literals).
lit_path() { printf '%s\n' "${CI_LAND_LITERALS:-${XDG_CONFIG_HOME:-$HOME/.config}/ci-land/literals}"; }

# lit_load LIST PATFILE: write LIST's patterns (blank and `#` lines dropped) to PATFILE and set
# LIT_NPAT. Returns 0 patterns loaded; 1 no patterns, and the list says so with the line
# `# ci-land: no literal patterns`; 2 LIST is unreadable; 3 no patterns and no such line.
lit_load() {
  LIT_NPAT=0
  [ -r "$1" ] || return 2
  grep -v -E '^[[:space:]]*(#|$)' "$1" >"$2" 2>/dev/null
  LIT_NPAT=$(grep -c '' "$2")
  [ "$LIT_NPAT" -gt 0 ] && return 0
  grep -qx '# ci-land: no literal patterns' "$1" 2>/dev/null && return 1
  return 3
}

# _lit_hits PATFILE: count stdin lines matching any pattern (case-insensitive ERE). Returns 2 when
# grep itself fails (exit >= 2: a broken pattern), so a bad list never reads as clean.
_lit_hits() {
  local c rc
  c=$(grep -c -i -E -f "$1" 2>/dev/null)
  rc=$?
  [ "$rc" -le 1 ] || return 2
  printf '%s\n' "${c:-0}"
}

# lit_count PATFILE GITDIR REV...: print "<added-lines> <message-lines>" matching counts over the
# revisions REV... (a range, or `<sha> --not --remotes`) of the repo at GITDIR.
# The added lines of EVERY commit (git log -p), not the net diff: the whole history is pushed. Plain
# `git log -p` prints nothing for a merge, so --remerge-diff (git 2.36+; older git fails closed)
# adds the lines a merge's own resolution introduced. A binary-only commit prints no '+' lines, so
# grep exits 1; under pipefail that must read as 0 matches, not a failure.
# Returns 0 counted; 2 a pattern did not run; 3 git could not read the revisions.
lit_count() {
  local pat=$1 dir=$2 d m rc
  shift 2
  [[ -o pipefail ]] || return 3
  d=$(git -C "$dir" log -p --remerge-diff --no-ext-diff --no-color --format= "$@" | { grep '^+' || [ $? -eq 1 ]; } | _lit_hits "$pat")
  rc=$?
  [ "$rc" -eq 0 ] || { [ "$rc" -eq 2 ] && return 2; return 3; }
  m=$(git -C "$dir" log --format=%B "$@" | _lit_hits "$pat")
  rc=$?
  [ "$rc" -eq 0 ] || { [ "$rc" -eq 2 ] && return 2; return 3; }
  printf '%s %s\n' "$d" "$m"
}
