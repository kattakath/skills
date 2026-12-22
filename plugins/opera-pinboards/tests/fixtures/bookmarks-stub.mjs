#!/usr/bin/env node
// A stand-in for the opera-bookmarks CLI: only what opera-pinboards calls.
//   ls pinboard --json --unmasked the nodes in $STUB_BOOKMARKS_STATE
//   mode --json                   {mode} from the state ("live" | "file")
//   add pinboard <title> <url>    appends a node (state.failAdd = true makes it exit 1)
// Synthetic only: every URL in a test is *.example.invalid or 127.0.0.1.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.env.STUB_BOOKMARKS_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const [cmd, ...a] = process.argv.slice(2);
if (cmd === "ls" && a[0] === "pinboard" && a.includes("--unmasked")) {
  console.log(JSON.stringify(state.nodes, null, 2));
} else if (cmd === "mode") {
  console.log(JSON.stringify({ mode: state.mode, why: "stub" }));
} else if (cmd === "add" && a[0] === "pinboard" && a.length === 3) {
  if (state.mode !== "live") {
    console.error("opera-bookmarks: this command changes bookmarks and needs the running Opera");
    process.exit(3);
  }
  if (state.failAdd) {
    console.error("opera-bookmarks: stub add failure");
    process.exit(1);
  }
  const id = String(500 + state.nodes.length);
  state.nodes.push({ id, parentId: "7", title: a[1], url: a[2] });
  writeFileSync(file, JSON.stringify(state));
  console.log(`${id}\tcreated`);
} else {
  console.error(`bookmarks-stub: unsupported ${process.argv.slice(2).join(" ")}`);
  process.exit(64);
}
