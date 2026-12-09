#!/usr/bin/env node
// Writes a SYNTHETIC Opera Bookmarks file to argv[2] (every URL *.example.invalid), sized so
// both the JSON (~2.7 MB) and the HTML (~1.3 MB) export exceed 1 MiB: many pipe buffers.
"use strict";
const fs = require("node:fs");
const kids = [];
for (let i = 0; i < 16000; i++)
  kids.push({ id: String(100 + i), name: `Synthetic ${i}`, type: "url", url: `https://n${i}.example.invalid/path/${i}` });
/** @param {string} id @param {string} name @param {object[]} [children] */
const f = (id, name, children = []) => ({ id, name, type: "folder", children });
const roots = {
  bookmark_bar: f("1", "Bar", kids),
  other: f("2", "Imported"),
  synced: f("3", "Mobile"),
  custom_root: {
    unsorted: f("4", "Unsorted"),
    userRoot: f("5", "Other"),
    speedDial: f("6", "Speed Dials"),
    pinboard: f("7", "Pinboard"),
    unsyncedPinboard: f("8", "Unsynced Pinboard"),
    trash: f("9", "Trash"),
  },
};
fs.writeFileSync(process.argv[2], JSON.stringify({ checksum: "0", version: 1, roots }));
