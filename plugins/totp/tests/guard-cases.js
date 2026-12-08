#!/usr/bin/env node
// totp-guard case table, run through the real hook entry (stdin JSON -> exit code + stderr).
// Every rule has a deny row, an allow row and a mention-as-data row.
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const GUARD = path.join(__dirname, "..", "scripts", "totp-guard.js");

/** @type {[string, "deny" | "allow", string][]} */
const CASES = [
  // R1 totp code --print
  ["R1 deny: code --print", "deny", "totp code github me --print"],
  ["R1 deny: --print before args", "deny", "totp code --print github me"],
  ["R1 deny: via sudo/env wrapper", "deny", "env FOO=1 totp code github me --print"],
  ["R1 deny: via bash -lc", "deny", "bash -lc 'totp code github me --print'"],
  ["R1 deny: via eval", "deny", "eval \"totp code github me --print\""],
  ["R1 deny: after &&", "deny", "cd /tmp && totp code github me --print | cat"],
  ["R1 allow: clipboard code", "allow", "totp code github me"],
  ["R1 allow: --no-clip without print", "allow", "totp code github me --no-clip"],
  ["R1 data: commit message", "allow", "git commit -m 'guard: deny totp code x y --print'"],
  ["R1 data: grep pattern", "allow", "grep -rn \"totp code .* --print\" plugins/"],
  ["R1 data: cat heredoc body", "allow", "cat > notes.md <<'EOF'\nnever run totp code a b --print\nEOF"],

  // R2 totp add
  ["R2 deny: no --from-clipboard", "deny", "totp add github me"],
  ["R2 deny: piped key", "deny", "echo JBSWY3DPEHPK3PXP | totp add github me --from-clipboard"],
  ["R2 deny: redirected key", "deny", "totp add github me --from-clipboard < key.txt"],
  ["R2 deny: herestring key", "deny", "totp add github me --from-clipboard <<< JBSWY3DPEHPK3PXP"],
  ["R2 deny: heredoc key", "deny", "totp add github me --from-clipboard <<EOF\nJBSWY3DPEHPK3PXP\nEOF"],
  ["R2 allow: from clipboard", "allow", "totp add github me --from-clipboard"],
  ["R2 allow: stderr redirect only", "allow", "totp add github me --from-clipboard 2>/dev/null"],
  ["R2 data: echo mentions add", "allow", "echo 'run: totp add github me'"],

  // R3 secret … totp:*
  ["R3 deny: secret copy", "deny", "secret copy totp:github:me"],
  ["R3 deny: secret exec ENV=", "deny", "secret exec K=totp:github:me -- ./x.sh"],
  ["R3 deny: secret reveal", "deny", "secret reveal totp:github:me"],
  ["R3 deny: secret bind", "deny", "secret bind totp:github:me SEED"],
  ["R3 deny: secret set", "deny", "secret set --no-export totp:github:me"],
  ["R3 deny: secret rm", "deny", "secret rm totp:github:me"],
  ["R3 deny: secret adopt", "deny", "secret adopt totp:github:me"],
  ["R3 allow: secret ls", "allow", "secret ls --long"],
  ["R3 allow: secret fp", "allow", "secret fp totp:github:me"],
  ["R3 allow: other service", "allow", "secret copy glab:gitlab.com:token"],
  ["R3 data: grep for service", "allow", "grep -n 'secret copy totp:' README.md"],

  // R4 oathtool
  ["R4 deny: key on argv", "deny", "oathtool --totp -b JBSWY3DPEHPK3PXP"],
  ["R4 deny: key on stdin", "deny", "printf %s \"$K\" | oathtool --totp -b -"],
  ["R4 deny: by full path", "deny", "/nix/store/abc-oath-toolkit/bin/oathtool --totp -b X"],
  ["R4 deny: bare", "deny", "oathtool"],
  ["R4 allow: --version", "allow", "oathtool --version"],
  ["R4 allow: command -v", "allow", "command -v oathtool"],
  ["R4 data: nix search", "allow", "nix search nixpkgs oath-toolkit"],

  // R5 printing $TOTP
  ["R5 deny: echo in exec", "deny", "totp exec github me -- sh -c 'echo \"$TOTP\"'"],
  ["R5 deny: printf braces", "deny", "totp exec github me -- bash -c 'printf %s ${TOTP}'"],
  ["R5 deny: printenv TOTP", "deny", "totp exec github me -- printenv TOTP"],
  ["R5 deny: bare env in exec", "deny", "totp exec github me -- env"],
  ["R5 deny: export -p in exec", "deny", "totp exec github me -- sh -c 'export -p'"],
  ["R5 deny: echo outside exec", "deny", "echo $TOTP"],
  ["R5 allow: adb typer", "allow", "totp exec github me -- sh -c 'adb shell input text \"$TOTP\"'"],
  ["R5 allow: script by path", "allow", "totp exec github me -- ./type-code.sh"],
  ["R5 allow: echo other var", "allow", "echo \"$TOTP_HOME $TOTPX\""],
  ["R5 allow: env with cmd in exec", "allow", "totp exec github me -- env LANG=C ./type-code.sh"],
  ["R5 data: commit mentions echo", "allow", "git commit -m 'never echo $TOTP'"],

  // Command positions: substitutions, keywords, braces, nix runners
  ["pos deny: $() in double quotes", "deny", "code=\"$(totp code i a --print)\""],
  ["pos deny: backticks", "deny", "echo `totp code i a --print`"],
  ["pos deny: backticks in double quotes", "deny", "x=\"`oathtool --totp -b K`\""],
  ["pos deny: if !", "deny", "if ! totp code i a --print; then echo no; fi"],
  ["pos deny: for/do", "deny", "for s in a b; do secret copy totp:$s:me; done"],
  ["pos deny: brace group", "deny", "{ totp code i a --print; }"],
  ["pos deny: subshell", "deny", "(totp code i a --print)"],
  ["pos deny: nix shell -c oathtool", "deny", "nix shell nixpkgs#oath-toolkit -c oathtool --totp -b K"],
  ["pos deny: nix run oath-toolkit", "deny", "nix run nixpkgs#oath-toolkit -- --totp -b K"],
  ["pos deny: nix-shell --run", "deny", "nix-shell -p oath-toolkit --run 'oathtool --totp -b K'"],
  ["pos allow: $() in single quotes", "allow", "echo '$(totp code i a --print)' > notes.md"],
  ["pos allow: nix run other", "allow", "nix run nixpkgs#hello"],
  ["R5 allow: single-quoted mention", "allow", "echo 'never echo $TOTP' >> notes.md"],

  // Read-only CLI and unrelated
  ["ok: ls", "allow", "totp ls"],
  ["ok: doctor", "allow", "totp doctor"],
  ["ok: rm", "allow", "totp rm github me --yes"],
  ["ok: add --force", "allow", "totp add github me --from-clipboard --force"],
  ["ok: unrelated", "allow", "ls -la && git status"],
];

let fail = 0;
for (const [name, want, command] of CASES) {
  const r = spawnSync("node", [GUARD], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
  });
  const got = r.status === 2 ? "deny" : r.status === 0 ? "allow" : `exit ${r.status}`;
  const quietOk = got === "deny" ? /^totp-guard: /.test(r.stderr) : r.stderr === "" && r.stdout === "";
  if (got !== want || !quietOk) {
    fail++;
    console.log(`FAIL ${name}: want ${want}, got ${got}; stderr=${JSON.stringify(r.stderr)}`);
  }
}

// Non-Bash tools are ignored.
const other = spawnSync("node", [GUARD], {
  input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } }),
  encoding: "utf8",
});
if (other.status !== 0) { fail++; console.log("FAIL non-Bash tool not ignored"); }

console.log(`${CASES.length + 1 - fail}/${CASES.length + 1} totp-guard cases pass`);
process.exit(fail ? 1 : 0);
