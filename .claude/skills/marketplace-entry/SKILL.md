---
name: marketplace-entry
description: Add, update, or validate a plugin entry in this repo's own marketplace.json/INDEX.md. Use when adding a plugin under plugins/ (a lone skill is a one-skill plugin), or when marketplace.json, index/*.json, or INDEX.md need to change together.
---

The procedure lives in ONE place, this repo's `CLAUDE.md`. Read and follow, in order:

1. **§ Adding a plugin** (and § Never use `source: "./"`): the layout, the manifest, the
   README, the alpha-sorted marketplace entry, `scripts/build-index.py`.
2. **§ Versioning**: the semver `version` in `plugin.json` that CI forces up on every change.
3. **§ Validating before you push**: the pinned CLI and the other local checks.
4. **§ Shipping a change**: how the change lands.

Do not restate any of it here; a copy drifts (this file once contradicted `CLAUDE.md` on four
points).
