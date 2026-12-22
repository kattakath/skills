#!/usr/bin/env node
// A stand-in for macOS sips: `convert-stub -s format jpeg <in> --out <out>` writes a tiny
// JPEG (magic bytes only), so the conversion seam runs on Linux CI.
import { writeFileSync } from "node:fs";

const a = process.argv.slice(2);
const out = a[a.indexOf("--out") + 1];
if (a[0] !== "-s" || a[1] !== "format" || a[2] !== "jpeg" || !out) process.exit(2);
writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]));
