#!/usr/bin/env node
// Runs the shared package verification of solidora/_workflows (actions/verify-packages) on
// this repository: it packs every publishable package and checks the tarballs, their imports
// and the release config. CI runs the copy of its own _workflows checkout, given in
// SOLIDORA_VERIFY_PACKAGES; a local run downloads it from _workflows main, the ref every
// workflow of this repository uses.
//
// Needs `vp run build` to have run first. Run it with: vp run verify-packages [--tarballs <dir>]

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const SOURCE =
  "https://raw.githubusercontent.com/solidora/_workflows/main/actions/verify-packages/verify.mjs";

let script = process.env.SOLIDORA_VERIFY_PACKAGES;
if (script === undefined || script === "") {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`${SOURCE}: HTTP ${response.status}`);
  mkdirSync("node_modules/.cache/solidora", { recursive: true });
  script = "node_modules/.cache/solidora/verify-packages.mjs";
  writeFileSync(script, await response.text());
}

const { status } = spawnSync(process.execPath, [script, ...process.argv.slice(2)], {
  stdio: "inherit",
});
process.exitCode = status ?? 1;
