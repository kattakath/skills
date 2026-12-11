#!/usr/bin/env bash
# scripts/ci-gates against REAL git, a local bare remote and real ranges. Only gitleaks is
# stubbed, and the stub is range-aware: it runs `git log -p` over the --log-opts it was given and
# "finds" a leak when the marker below is in it. So a planted secret, a clean range and a
# new-branch range are told apart by WHICH commits the range covers, not by a flag.
# Prints "ci-gates: <pass> passed, <fail> failed"; exit 0 only when all pass.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
CG=${CG:-$HERE/../scripts/ci-gates}
T=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$T"' EXIT
export GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$T/xdg" XDG_CACHE_HOME="$T/cache"
git config --global user.email t@t
git config --global user.name t
git config --global init.defaultBranch main
mkdir -p "$T/bin" "$T/xdg/ci-land" "$T/cache"
MARK=PLANTED_SECRET_7f3a
cat >"$T/bin/gitleaks" <<EOF
#!/usr/bin/env bash
echo "gitleaks \$*" >>"$T/gitleaks.log"
opts=
for a in "\$@"; do case \$a in --log-opts=*) opts=\${a#--log-opts=} ;; esac; done
# shellcheck disable=SC2086 # gitleaks itself splits --log-opts on spaces
if git log -p --format= \$opts | grep -q '$MARK'; then echo "leak: REDACTED" >&2; exit 1; fi
exit 0
EOF
chmod +x "$T/bin/gitleaks"
export PATH="$T/bin:$PATH"
printf '# client literals\nacme-secret-client\n' >"$T/xdg/ci-land/literals"
unset CI_LAND_LITERALS
pass=0 fail=0
check() { if [ "$2" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL ci-gates: %s\n  got:  %s\n  want: %s\n' "$1" "$2" "$3"; fi; }

fresh() { # a bare remote with one commit, and a clone W
  rm -rf "$T/remote.git" "$T/w"
  git init -q --bare "$T/remote.git"
  git clone -q "$T/remote.git" "$T/seed" 2>/dev/null
  git -C "$T/seed" commit -q --allow-empty -m init
  git -C "$T/seed" push -q origin HEAD:main
  rm -rf "$T/seed"
  git clone -q "$T/remote.git" "$T/w"
}
commit() { # file text message
  printf '%s\n' "$2" >"$T/w/$1"
  git -C "$T/w" add -A && git -C "$T/w" commit -q -m "$3"
}
gates() { # args... -> RC OUT ERR, run inside W
  local o e
  o=$(mktemp) e=$(mktemp)
  (cd "$T/w" && "$CG" "$@") >"$o" 2>"$e"
  RC=$?
  OUT=$(cat "$o") ERR=$(cat "$e")
  rm -f "$o" "$e"
}
said() { printf '%s' "$ERR" | grep -c -- "$1"; } # stderr lines matching

# contract surface
out=$("$CG" --help 2>/dev/null); rc=$?
check "--help: stdout, exit 0" "$rc:${out%%$'\n'*}" "0:usage: ci-gates [--literals|--no-literals] --range <git-revision-range>"
"$CG" --bogus 2>/dev/null; check "unknown option: exit 2" "$?" 2
"$CG" --literals 2>/dev/null; check "no --range (and no --dry-run): exit 2" "$?" 2
"$CG" --range 2>/dev/null; check "--range with no value: exit 2" "$?" 2

# a planted secret in the range: gitleaks refuses, the message names the range
fresh; commit a.txt hello "add a"; commit key.txt "token=$MARK" "add key"
gates --range origin/main..HEAD
check "planted secret in a..b: exit 3, the gitleaks message" "$RC:$(said "gitleaks found something (or failed) in 'origin/main..HEAD'")" "3:1"
check "planted secret: gitleaks got the range as its --log-opts" "$(grep -c -- '--log-opts=origin/main..HEAD ' "$T/gitleaks.log")" 1
rm -f "$T/gitleaks.log"

# a clean range: exit 0, one summary line naming the commit count
fresh; commit a.txt hello "add a"; commit b.txt world "add b"
gates --range origin/main..HEAD
check "clean a..b: exit 0, clean on 2 commits" "$RC:$(said "^ci-gates: clean on 2 commit(s) in 'origin/main..HEAD'")" "0:1"
check "clean a..b: nothing on stdout" "$OUT" ""
gates --range HEAD..HEAD
check "empty range: exit 0, says nothing to scan, gitleaks not run" "$RC:$(said 'nothing to scan'):$(grep -c 'HEAD..HEAD' "$T/gitleaks.log")" "0:1:0"
rm -f "$T/gitleaks.log"

# a new-branch range (<sha> --not --remotes): a secret already on the remote is out of range
# and must not be flagged; a secret in the new commits must be. Both argument forms work.
fresh; commit old.txt "token=$MARK" "old, already pushed"; git -C "$T/w" push -q origin HEAD:main
git -C "$T/w" checkout -q -b feat; commit a.txt hello "feat a"; sha=$(git -C "$T/w" rev-parse HEAD)
gates --range "$sha" --not --remotes
check "new branch, separate words: exit 0, clean on 1 commit" "$RC:$(said "clean on 1 commit(s) in '$sha --not --remotes'")" "0:1"
gates --range "$sha --not --remotes"
check "new branch, one quoted string: exit 0, clean on 1 commit" "$RC:$(said "clean on 1 commit(s) in '$sha --not --remotes'")" "0:1"
check "new branch: gitleaks got the whole range as one --log-opts" "$(grep -c -- "--log-opts=$sha --not --remotes " "$T/gitleaks.log")" 2
commit key.txt "token=$MARK" "feat key"; sha=$(git -C "$T/w" rev-parse HEAD)
gates --range "$sha" --not --remotes
check "new branch with a planted secret: exit 3" "$RC:$(said 'gitleaks found something')" "3:1"
rm -f "$T/gitleaks.log"

# a literal hit with --literals; the same content passes with --no-literals
fresh; commit a.txt "for ACME-Secret-Client only" "add a"
gates --literals --range origin/main..HEAD
check "literal in an added line, --literals: exit 3, counts" "$RC:$(said 'client literals matched: 1 added line(s), 0 commit-message line(s)')" "3:1"
check "literal: the pattern is never printed" "$(printf '%s%s' "$OUT" "$ERR" | grep -ci 'acme-secret-client')" 0
gates --range origin/main..HEAD
check "--literals is the default" "$RC" 3
gates --no-literals --range origin/main..HEAD
check "same content, --no-literals: exit 0, says literals skipped" "$RC:$(said 'literals: skipped (--no-literals)')" "0:1"
gates --range origin/main..HEAD --no-literals
check "--no-literals after --range is a flag, not part of the range" "$RC:$(said "clean on 1 commit(s) in 'origin/main..HEAD'")" "0:1"
gates --range "$(git -C "$T/w" rev-parse HEAD) --not --remotes" --no-literals
check "--no-literals after a quoted new-branch range: exit 0" "$RC" 0
fresh; commit a.txt hello "fix for acme-secret-client"
gates --range origin/main..HEAD
check "literal in a commit message: exit 3, counts" "$RC:$(said '0 added line(s), 1 commit-message line(s)')" "3:1"
# added in one commit, removed in the next: the net diff is empty, but both commits get pushed
fresh; commit a.txt "for ACME-Secret-Client" "add a"; commit a.txt hello "scrub a"
gates --range origin/main..HEAD
check "literal added then removed inside the range: still exit 3" "$RC" 3

# a literal that only a merge's conflict resolution adds: plain `git log -p` shows no diff for a
# merge, so this passes unless the merge is read too
fresh; commit f.txt main-side "main side"; git -C "$T/w" checkout -q -b side HEAD~1
commit f.txt side-side "side side"; git -C "$T/w" checkout -q main
git -C "$T/w" merge -q side >/dev/null 2>&1; printf 'for ACME-Secret-Client\n' >"$T/w/f.txt"
git -C "$T/w" add -A; git -C "$T/w" commit -q -m "merge side"
gates --range origin/main..HEAD
check "literal added only in a merge resolution: exit 3" "$RC:$(said 'client literals matched: 1 added line(s)')" "3:1"

# a binary-only commit has no '+' lines: that is 0 literals, not a failure
fresh; printf 'seal\000\001\002\377' >"$T/w/secret.age"; git -C "$T/w" add -A; git -C "$T/w" commit -q -m "re-seal"
gates --range origin/main..HEAD
check "binary-only commit: exit 0" "$RC" 0

# the literal list fails closed
fresh; commit a.txt hello "add a"
CI_LAND_LITERALS="$T/none" gates --range origin/main..HEAD
check "missing literals file: exit 3, names the path" "$RC:$(said "no readable literal-pattern list at $T/none")" "3:1"
CI_LAND_LITERALS="$T/none" gates --no-literals --range origin/main..HEAD
check "missing literals file, --no-literals: the list is not read, exit 0" "$RC" 0
mv "$T/xdg/ci-land/literals" "$T/lits"
gates --range origin/main..HEAD
check "default path (XDG_CONFIG_HOME/ci-land/literals) missing: exit 3" "$RC:$(said "no readable literal-pattern list at $T/xdg/ci-land/literals")" "3:1"
mv "$T/lits" "$T/xdg/ci-land/literals"
printf '# nothing here\n' >"$T/empty"
CI_LAND_LITERALS="$T/empty" gates --range origin/main..HEAD
check "patternless list without the marker: exit 3" "$RC:$(said 'has no patterns')" "3:1"
printf '(\n' >"$T/badre"
CI_LAND_LITERALS="$T/badre" gates --range origin/main..HEAD
check "a broken pattern (grep exit 2): exit 3, one message" "$RC:$(said 'did not run (grep exit 2)'):$(printf '%s\n' "$ERR" | grep -c '^ci-gates:')" "3:1:1"
printf '# ci-land: no literal patterns\n' >"$T/marked"
CI_LAND_LITERALS="$T/marked" gates --range origin/main..HEAD
check "list marked as none on purpose: exit 0" "$RC:$(said 'literals: marked as none')" "0:1"

# a range git rejects: refused with a message, never git's own exit code
gates --range no-such-ref..HEAD
check "a range git rejects: exit 3, says so" "$RC:$(said "git rejects the range 'no-such-ref..HEAD'")" "3:1"

# a failing resolver fails closed: no gitleaks on PATH, an empty cache, and a curl that fails
mkdir -p "$T/nogl"
printf '#!/usr/bin/env bash\necho curl-called >>"%s/curl.log"\nexit 22\n' "$T" >"$T/nogl/curl"
chmod +x "$T/nogl/curl"
nogl_path="$T/nogl"
IFS=: read -r -a dirs <<<"$PATH"
for d in "${dirs[@]}"; do [ -x "$d/gitleaks" ] || nogl_path="$nogl_path:$d"; done
PATH="$nogl_path" gates --range origin/main..HEAD
check "failing resolver: exit 3, the resolver message, no scan" "$RC:$(said 'gitleaks is not on PATH and the pinned release could not be downloaded or verified'):$(said 'clean on')" "3:1:0"
check "failing resolver: it tried the pinned download (curl stub), not the network" "$(test -f "$T/curl.log" && echo tried || echo skipped)" "$(case "$(uname -s)_$(uname -m)" in Darwin_arm64 | Linux_x86_64 | Linux_aarch64) echo tried ;; *) echo skipped ;; esac)"
PATH="$nogl_path" gates --no-literals --dry-run
check "failing resolver: --dry-run refuses too" "$RC" 3

# --dry-run: prints what would run on stdout, scans nothing
rm -f "$T/gitleaks.log"
gates --dry-run
check "--dry-run: exit 0, gitleaks source and pattern count on stdout" "$RC:$OUT" "0:gitleaks: gitleaks; literals: 1 pattern(s)"
check "--dry-run: gitleaks never invoked" "$(test -f "$T/gitleaks.log" && echo ran || echo none)" none
CI_LAND_LITERALS="$T/none" gates --dry-run
check "--dry-run with no literal list: exit 3" "$RC" 3

echo "ci-gates: $pass passed, $fail failed"
[ "$fail" = 0 ]
