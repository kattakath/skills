#!/usr/bin/env bash
# canon-review leak gates over the window, mechanically (no model), on the clones inputs.sh made:
#   gitleaks  over each repo's window commits. Resolved from PATH, else a PINNED release download
#             verified by sha256 (a cloud session has no gitleaks). Unobtainable means "failed",
#             and the body says so; it is never a silent pass.
#   literals  the client-literal patterns over the window's messages and added lines, ONLY if
#             the list is reachable ($CI_LAND_LITERALS, else ~/.config/ci-land/literals, the
#             config ci-watch's ci-land reads). In a cloud session it isn't: "skipped".
#             A list marked `# ci-land: no literal patterns` is "skipped" too; one with no
#             patterns and no marker is broken: "failed". Merge resolutions are scanned.
#
#   scan.sh OUTDIR     reads OUTDIR/commits.json, writes OUTDIR/gates.json
#                      {"gitleaks": clean|found|failed, "literals": clean|found|failed|skipped}
# Counts only: a finding's text or a pattern is never printed. Exit: 0 written (whatever the
# result); 1 unreadable inputs; 2 usage.
set -u -o pipefail
case ${1:-} in -h | --help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 1 ] || { echo "usage: scan.sh OUTDIR" >&2; exit 2; }
out=$1
jq -e 'type == "array"' "$out/commits.json" >/dev/null 2>&1 || { echo "scan.sh: no readable $out/commits.json" >&2; exit 1; }

# The ONE gitleaks resolver (PATH, else the sha256-pinned release): a GENERATED copy of
# ci-watch's scripts/gitleaks-resolve.sh, kept identical by build-index.py --check.
# shellcheck source=gitleaks-resolve.sh
. "$(cd "$(dirname "$0")" && pwd)/gitleaks-resolve.sh" || { echo "scan.sh: cannot load gitleaks-resolve.sh" >&2; exit 1; }
if gl_resolve "$out/bin"; then leaks() { gl "$@"; }; else leaks() { return 127; }; fi

# The ONE literal scan: a GENERATED copy of ci-watch's scripts/lit-scan.sh (build-index.py --check),
# so this gate reads the list and the history exactly as ci-land's does.
# shellcheck source=lit-scan.sh
. "$(cd "$(dirname "$0")" && pwd)/lit-scan.sh" || { echo "scan.sh: cannot load lit-scan.sh" >&2; exit 1; }
pat=$(mktemp) || exit 1
trap 'rm -f "$pat"' EXIT
# 0 patterns; 1 the list is marked as having none; 2 unreachable (a cloud session); 3 a list with
# no patterns and no marker is broken, so it reads as failed, never as a pass.
lit_load "$(lit_path)" "$pat"
case $? in 0) literals=clean ;; 1 | 2) literals=skipped ;; *) literals=failed ;; esac
gl=clean

while IFS=$'\t' read -r _repo dir oldest; do
  [ -n "$oldest" ] && [ -d "$dir" ] || continue
  range="$oldest^..HEAD"
  git -C "$dir" rev-parse -q --verify "$oldest^" >/dev/null 2>&1 || range=HEAD # the repo's first commit
  git -C "$dir" checkout -q --detach "origin/$(git -C "$dir" symbolic-ref --short refs/remotes/origin/HEAD | sed 's|^origin/||')" 2>/dev/null
  # --exit-code 42: gitleaks exits 1 on an ERROR too (measured), so a leak needs its own code.
  leaks git --exit-code 42 --log-opts="$range" --redact --no-banner "$dir" >/dev/null 2>&1
  case $? in 0) ;; 42) gl=found ;; *) [ "$gl" = found ] || gl=failed ;; esac
  if [ "$literals" = clean ] || [ "$literals" = found ]; then
    if counts=$(lit_count "$pat" "$dir" "$range"); then
      read -r d m <<<"$counts"
      [ $((d + m)) -gt 0 ] && literals=found
    else
      [ "$literals" = found ] || literals=failed
    fi
  fi
done < <(jq -r '.[] | select((.commits | length) > 0) | [.repo, .dir, .commits[-1].sha] | @tsv' "$out/commits.json")

jq -n --arg g "$gl" --arg l "$literals" '{gitleaks: $g, literals: $l}' >"$out/gates.json"
echo "scan.sh: gitleaks $gl; client literals $literals" >&2
