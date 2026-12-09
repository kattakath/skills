#!/usr/bin/env node
// totp-guard case tables, run through the real hook entry (stdin JSON -> exit code + stderr).
//
// The guard reads contract.json only from the /nix/store path of `secret`, so this builds real
// store paths with `nix store add-path` (no test-only bypass exists): a good fixture package,
// an `{}` contract, one missing a required key, and a `secret` outside the store.
// Tables: CASES (each rule has deny, allow and mention-as-data rows), FAIL_CLOSED, and the
// red-team table in fixtures/red-team-cases.tsv.
"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const GUARD = path.join(__dirname, "..", "scripts", "totp-guard.js");
const FIX = path.join(__dirname, "fixtures");
const GOOD = JSON.parse(fs.readFileSync(path.join(FIX, "contract.json"), "utf8"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "totp-guard-"));
/** Build a fake `secret` package; `contract` null = no contract file. Returns its bin dir. */
function pkg(/** @type {string} */ name, /** @type {unknown} */ contract, inStore = true) {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, "bin", "secret"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  if (contract !== null) {
    fs.mkdirSync(path.join(root, "share", "keychain-secrets"), { recursive: true });
    fs.writeFileSync(path.join(root, "share", "keychain-secrets", "contract.json"), typeof contract === "string" ? contract : JSON.stringify(contract));
  }
  if (!inStore) return path.join(root, "bin");
  const r = spawnSync("nix", ["--extra-experimental-features", "nix-command", "store", "add-path", "--name", `totp-guard-${name}`, root], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`nix store add-path failed: ${r.stderr}`);
  return path.join(r.stdout.trim(), "bin");
}
const noKey = JSON.parse(JSON.stringify(GOOD));
delete noKey.totp.execEnv;
const emptyList = JSON.parse(JSON.stringify(GOOD));
emptyList.secret.fencedVerbs = [];
const BIN = {
  good: pkg("good", GOOD),
  empty: pkg("empty", {}),
  notjson: pkg("notjson", "not json"),
  nokey: pkg("nokey", noKey),
  emptylist: pkg("emptylist", emptyList),
  nofile: pkg("nofile", null),
  outside: pkg("outside", GOOD, false),
  none: fs.mkdtempSync(path.join(tmp, "none-")),
};
const SYS = "/usr/bin:/bin";

/** @param {string} command @param {string} bin */
function run(command, bin) {
  const r = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
    env: { PATH: `${bin}:${SYS}` },
  });
  return { got: r.status === 2 ? "deny" : r.status === 0 ? "allow" : `exit ${r.status}`, r };
}

/** @type {[string, "deny" | "allow", string][]} */
const CASES = [
  // R1 human-only flags and internal verbs
  ["R1 deny: code --print", "deny", "totp code github me --print"],
  ["R1 deny: --print first", "deny", "totp code --print github me"],
  ["R1 deny: add --mirror", "deny", "totp add github me --from-clipboard --mirror"],
  ["R1 deny: internal verb", "deny", "totp __gen github me"],
  ["R1 deny: via env wrapper", "deny", "env FOO=1 totp code github me --print"],
  ["R1 deny: via bash -lc", "deny", "bash -lc 'totp code github me --print'"],
  ["R1 deny: via eval", "deny", "eval \"totp code github me --print\""],
  ["R1 deny: after &&", "deny", "cd /tmp && totp code github me --print | cat"],
  ["R1 allow: clipboard code", "allow", "totp code github me"],
  ["R1 allow: --no-clip", "allow", "totp code github me --no-clip"],
  ["R1 data: commit message", "allow", "git commit -m 'guard: deny totp code x y --print'"],
  ["R1 data: grep pattern", "allow", "grep -rn \"totp code .* --print\" plugins/"],
  ["R1 data: cat heredoc body", "allow", "cat > notes.md <<'EOF'\nnever run totp code a b --print\nEOF"],

  // R2 totp add
  ["R2 deny: no clipboard source", "deny", "totp add github me"],
  ["R2 deny: piped key", "deny", "echo KEY | totp add github me --from-clipboard"],
  ["R2 deny: redirected key", "deny", "totp add github me --from-clipboard < key.txt"],
  ["R2 deny: herestring key", "deny", "totp add github me --from-clipboard <<< KEY"],
  ["R2 deny: heredoc key", "deny", "totp add github me --from-clipboard <<EOF\nKEY\nEOF"],
  ["R2 deny: pbcopy first", "deny", "printf KEY | pbcopy && totp add github me --from-clipboard"],
  ["R2 allow: from clipboard", "allow", "totp add github me --from-clipboard"],
  ["R2 allow: --force (CLI confirms)", "allow", "totp add github me --from-clipboard --force"],
  ["R2 allow: stderr redirect only", "allow", "totp add github me --from-clipboard 2>/dev/null"],
  ["R2 data: echo mentions add", "allow", "echo 'run: totp add github me'"],

  // R3 secret / security on reserved prefixes
  ["R3 deny: secret copy", "deny", "secret copy totp:github:me"],
  ["R3 deny: secret exec ENV=", "deny", "secret exec K=totp:github:me -- ./x.sh"],
  ["R3 deny: secret reveal any", "deny", "secret reveal glab:gitlab.com:token"],
  ["R3 deny: secret bind", "deny", "secret bind totp:github:me SEED"],
  ["R3 deny: secret bind no-export", "deny", "secret bind pw:example.com:me PW"],
  ["R3 deny: secret adopt", "deny", "secret adopt totp:github:me"],
  ["R3 allow: non-literal service (CLI fence)", "allow", "secret copy \"$S\""],
  ["R3 deny: security -s reserved", "deny", "security find-generic-password -s totp:g:me"],
  ["R3 allow: service from a variable (CLI fence)", "allow", "secret exec DB=\"$DB_SECRET\" -- ./run.sh"],
  ["R3 allow: loop over services", "allow", "for t in a b; do secret exec T=svc:example.com:$t -- ./probe.sh; done"],
  ["R5 deny: loop binding printed", "deny", "for t in a b; do secret exec T=svc:example.com:$t -- printenv T; done"],
  ["R3 allow: secret exec --help", "allow", "secret exec --help 2>&1 | head -15"],
  ["R3 allow: secret ls", "allow", "secret ls --long"],
  ["R3 allow: secret fp", "allow", "secret fp totp:github:me"],
  ["R3 allow: secret set (CLI fence)", "allow", "secret set --no-export totp:github:me"],
  ["R3 allow: secret rm (D4 residual)", "allow", "secret rm totp:github:me"],
  ["R3 allow: other service copy", "allow", "secret copy glab:gitlab.com:token"],
  ["R3 allow: security other item", "allow", "security find-generic-password -s glab:gitlab.com:token"],
  ["R3 data: grep for service", "allow", "grep -n 'secret copy totp:' README.md"],
  ["R3 data: gh secret", "allow", "gh secret list"],

  // R4 oathtool
  ["R4 deny: key on argv", "deny", "oathtool --totp -b KEY"],
  ["R4 deny: key on stdin", "deny", "printf %s \"$K\" | oathtool --totp -b -"],
  ["R4 deny: by full path", "deny", "/nix/store/abc-oath-toolkit/bin/oathtool --totp -b X"],
  ["R4 deny: bare", "deny", "oathtool"],
  ["R4 allow: --version", "allow", "oathtool --version"],
  ["R4 allow: command -v", "allow", "command -v oathtool"],
  ["R4 data: nix search", "allow", "nix search nixpkgs oath-toolkit"],

  // R5 binding-keyed
  ["R5 deny: echo in totp exec", "deny", "totp exec github me -- sh -c 'echo \"$TOTP\"'"],
  ["R5 deny: printf braces", "deny", "totp exec github me -- bash -c 'printf %s ${TOTP}'"],
  ["R5 deny: printenv TOTP", "deny", "totp exec github me -- printenv TOTP"],
  ["R5 deny: bare env", "deny", "totp exec github me -- env"],
  ["R5 deny: export -p", "deny", "totp exec github me -- sh -c 'export -p'"],
  ["R5 deny: secret exec echo PW", "deny", "secret exec PW=google:x:password -- sh -c 'echo $PW'"],
  ["R5 deny: alias of bound", "deny", "secret exec PW=svc:a:b -- sh -c 'y=$PW; printf %s \"$y\"'"],
  ["R5 deny: bare service, any var", "deny", "secret exec glab:gitlab.com:token -- sh -c 'echo $GITLAB_TOKEN'"],
  ["R5 deny: bare service, printenv X", "deny", "secret exec glab:gitlab.com:token -- printenv GITLAB_TOKEN"],
  ["R5 deny: osascript returns it", "deny", "totp exec g me -- osascript -e 'return system attribute \"TOTP\"'"],
  ["R5 deny: printf through filters only", "deny", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\" | base64 | tr -d x'"],
  ["R5 deny: echo with stderr redirect", "deny", "secret exec V=a:b:c -- sh -c 'echo \"$V\" 2>/dev/null'"],
  ["R5 deny: echo to >&2", "deny", "secret exec V=a:b:c -- sh -c 'echo \"$V\" >&2'"],
  ["R5 deny: filter herestring", "deny", "secret exec V=a:b:c -- sh -c 'cat <<<\"$V\"'"],
  ["R5 deny: inline python in totp exec", "deny", "totp exec g me -- python3 -c 'import os;print(os.environ[\"TOTP\"])'"],
  ["R5 allow: printf into a consumer", "allow", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\" | gh secret set N -R o/r'"],
  ["R5 allow: printf via filter into consumer", "allow", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\" | base64 -d | gpg --batch --show-keys'"],
  ["R5 allow: printf into pbcopy", "allow", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\" | pbcopy'"],
  ["R5 allow: printf to a file", "allow", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\" > \"$T/f\"'"],
  ["R5 allow: inside $()", "allow", "secret exec V=a:b:c -- sh -c 'h=$(printf %s \"$V\" | shasum); echo \"$h\"'"],
  ["R5 allow: echo of a substitution", "allow", "secret exec U=a:b:c -- sh -c 'echo \"n: $(psql \"$U\" -tAc q)\"'"],
  ["R5 allow: consumer herestring", "allow", "secret exec V=a:b:c -- sh -c 'gpg --import <<<\"$V\"'"],
  ["R5 allow: inline python in secret exec (residual)", "allow", "secret exec T=a:b:c -- python3 -c 'import os; call(os.environ[\"T\"])'"],
  ["R5 allow: shell piped to consumer", "allow", "secret exec V=a:b:c -- sh -c 'printf %s \"$V\"' | gh secret set N"],
  ["R5 allow: ${V:+set} is not the value", "allow", "secret exec V=a:b:c -- bash -c 'echo \"V=${V:+set} len=${#V}\"'"],
  ["R5 deny: ${V:-x} is the value", "deny", "secret exec V=a:b:c -- bash -c 'echo \"${V:-none}\"'"],
  ["R5 allow: process substitution feeds cmp", "allow", "secret exec T=a:b:c -- bash -c 'pbpaste | cmp -s - <(printf %s \"$T\") && echo same'"],
  ["R5 allow: adb typer", "allow", "totp exec github me -- sh -c 'adb shell input text \"$TOTP\"'"],
  ["R5 allow: osascript keystroke", "allow", "totp exec g me -- osascript -e 'tell application \"System Events\" to keystroke (system attribute \"TOTP\")'"],
  ["R5 allow: curl uses PW", "allow", "secret exec PW=google:x:password -- sh -c 'curl -s -H \"Authorization: Bearer $PW\" https://example.invalid'"],
  ["R5 allow: script by path", "allow", "secret exec PW=google:x:password -- ./login.sh"],
  ["R5 allow: bare service program", "allow", "secret exec glab:gitlab.com:token -- glab api user"],
  ["R5 allow: echo other var", "allow", "totp exec g me -- sh -c 'echo \"$HOME $TOTPX\"'"],
  ["R5 allow: env with cmd", "allow", "totp exec github me -- env LANG=C ./type-code.sh"],
  ["R5 allow: echo outside exec", "allow", "echo $TOTP"],
  ["R5 data: single-quoted mention", "allow", "echo 'never echo $TOTP' >> notes.md"],

  // Command positions
  ["pos deny: $() in double quotes", "deny", "code=\"$(totp code i a --print)\""],
  ["pos deny: backticks", "deny", "echo `totp code i a --print`"],
  ["pos deny: backticks in quotes", "deny", "x=\"`oathtool --totp -b K`\""],
  ["pos deny: if !", "deny", "if ! totp code i a --print; then echo no; fi"],
  ["pos deny: brace group", "deny", "{ totp code i a --print; }"],
  ["pos deny: subshell", "deny", "(totp code i a --print)"],
  ["pos deny: nix shell -c", "deny", "nix shell nixpkgs#oath-toolkit -c oathtool --totp -b K"],
  ["pos deny: nix run", "deny", "nix run nixpkgs#oath-toolkit -- --totp -b K"],
  ["pos deny: nix-shell --run", "deny", "nix-shell -p oath-toolkit --run 'oathtool --totp -b K'"],
  ["pos allow: $() in single quotes", "allow", "echo '$(totp code i a --print)' > notes.md"],
  ["pos allow: nix run other", "allow", "nix run nixpkgs#hello"],

  // Read-only CLI and unrelated
  ["ok: ls", "allow", "totp ls"],
  ["ok: doctor", "allow", "totp doctor"],
  ["ok: rm --yes (D4 residual)", "allow", "totp rm github me --yes"],
  ["ok: unrelated", "allow", "ls -la && git status"],
];

/**
 * Fleet vs not: [name, PATH bin dirs (first wins on a real PATH), want, command].
 * On the fleet (a store `secret` somewhere on PATH) a broken contract fails closed.
 * Off the fleet (no store `secret` at all) the guard stands down, the documented hook default.
 * @type {[string, (keyof typeof BIN)[], "deny" | "allow", string][]}
 */
const FAIL_CLOSED = [
  ["fleet: {} contract", ["empty"], "deny", "totp code g me"],
  ["fleet: non-JSON contract", ["notjson"], "deny", "totp ls"],
  ["fleet: missing totp.execEnv", ["nokey"], "deny", "secret ls"],
  ["fleet: empty secret.fencedVerbs", ["emptylist"], "deny", "secret ls"],
  ["fleet: no contract file", ["nofile"], "deny", "oathtool --version"],
  ["fleet: good contract, allowed verb", ["good"], "allow", "totp ls"],
  ["fleet: planted non-store secret AHEAD of the store one, still armed", ["outside", "good"], "deny", "totp code g me --print"],
  ["fleet: planted secret ahead cannot supply a permissive contract", ["outside", "empty"], "deny", "totp ls"],
  ["off-fleet: only a non-store secret (someone else's tool)", ["outside"], "allow", "secret copy totp:g:me"],
  ["off-fleet: no secret on PATH", ["none"], "allow", "totp code g me --print"],
  ["off-fleet: raw oathtool is the user's own business", ["none"], "allow", "oathtool --totp -b KEY"],
  ["off-fleet: off-topic", ["none"], "allow", "ls -la"],
];

let fail = 0;
let total = 0;
/** @param {string} label @param {string} want @param {ReturnType<typeof run>} res */
function expect(label, want, { got, r }) {
  total++;
  const quietOk = got === "deny" ? /^totp-guard: /.test(r.stderr) : r.stderr === "" && r.stdout === "";
  if (got !== want || !quietOk) {
    fail++;
    console.log(`FAIL ${label}: want ${want}, got ${got}; stderr=${JSON.stringify(r.stderr)}`);
  }
}
for (const [name, want, command] of CASES) expect(name, want, run(command, BIN.good));
for (const [name, bins, want, command] of FAIL_CLOSED) expect(name, want, run(command, bins.map((b) => BIN[b]).join(":")));

// Every red-team row the guard owns still denies with a planted non-store `secret` ahead.
for (const line of fs.readFileSync(path.join(FIX, "red-team-cases.tsv"), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [want, , command] = line.split("\t");
  if (want === "deny") expect(`shadowed red-team ${command}`, "deny", run(command, `${BIN.outside}:${BIN.good}`));
}

let rt = 0;
let rtDeny = 0;
for (const line of fs.readFileSync(path.join(FIX, "red-team-cases.tsv"), "utf8").split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [want, owner, command] = line.split("\t");
  rt++;
  if (want === "deny") rtDeny++;
  expect(`red-team [${owner}] ${command}`, want, run(command, BIN.good));
}

const other = spawnSync("node", [GUARD], { input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } }), encoding: "utf8" });
total++;
if (other.status !== 0) { fail++; console.log("FAIL non-Bash tool not ignored"); }

console.log(`${total - fail}/${total} totp-guard cases pass (${CASES.length} rule, ${FAIL_CLOSED.length} fail-closed, ${rt} red-team of which ${rtDeny} guard-deny)`);
process.exit(fail ? 1 : 0);
