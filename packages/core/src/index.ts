/**
 * Native process providers: the programs of the system, through `node:child_process`, and our own.
 * @module
 */
import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
// Its default export: the others don't have what it inherits, such as on().
import process from "node:process";
import { readCommand } from "./call.ts";
import type { ICurrentProcessProvider } from "./current-types.ts";
import {
  createNativeCurrentProvider,
  createNativeProcessProvider,
  createNativeRunnerProvider,
  type IProviderBuilder,
} from "./native-builder.ts";
import type { IProcessProvider, IProcessRunnerProvider, ProcessConfiguration } from "./types.ts";

const node = { childProcess, fs, os, process };

/**
 * Starts building the provider of one program, already configured:
 * `createProcessProvider("node", ["server.js", "--port", "80"]).asNative().create()`. `program` is
 * a name or a path. There is no shell: the arguments reach it exactly as given.
 * @throws {TypeError} If any of it is invalid.
 */
export function createProcessProvider(
  program: string,
  args?: readonly string[],
  configuration?: ProcessConfiguration,
): IProviderBuilder<IProcessProvider> {
  return createNativeProcessProvider(node, readCommand(program, args, configuration));
}

/** Starts building the provider that runs any program, with any arguments. */
export function createProcessRunnerProvider(): IProviderBuilder<IProcessRunnerProvider> {
  return createNativeRunnerProvider(node);
}

/** Starts building the provider of our own program: what it reads, prints and receives. */
export function createCurrentProcessProvider(): IProviderBuilder<ICurrentProcessProvider> {
  return createNativeCurrentProvider(node);
}

export * from "./common.ts";
export type { INativeProviderBuilder, IProviderBuilder } from "./native-builder.ts";
