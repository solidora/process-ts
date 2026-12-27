/**
 * Native process providers: run the programs of the system, through `node:child_process`, with
 * `createProcessProvider().asNative()`.
 * @module
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
// Its default export: the others don't have what it inherits, such as on().
import process from "node:process";
import { createNativeProcessProvider, type IProcessProviderBuilder } from "./system-builder.ts";

/** Starts building a native process provider: `asNative()` runs the programs of the system. */
export function createProcessProvider(): IProcessProviderBuilder {
  return createNativeProcessProvider({ childProcess, fs, os, process });
}

export * from "./common.ts";
export type { INativeProcessProviderBuilder, IProcessProviderBuilder } from "./system-builder.ts";
