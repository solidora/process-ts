/** The Node modules that run programs. */
export interface INodeModules {
  readonly childProcess: Pick<typeof import("node:child_process"), "spawn">;
  readonly fs: typeof import("node:fs");
  readonly os: Pick<typeof import("node:os"), "constants">;
  readonly process: Pick<typeof import("node:process"), "env" | "platform" | "versions">;
}

/** What `node:process` has for our own program. */
type CurrentProcessModule = Pick<
  typeof import("node:process"),
  "argv" | "exit" | "kill" | "off" | "on" | "pid" | "stderr" | "stdin" | "stdout" | "versions"
>;

/** The Node modules that our own program is seen through. */
export interface ICurrentNodeModules {
  readonly fs: Pick<typeof import("node:fs"), "createReadStream">;
  readonly process: CurrentProcessModule;
}

/**
 * Checks `modules` are the real ones: the `browser` field of the package makes bundlers replace
 * them by empty ones for browsers.
 * @throws {TypeError} If they are empty.
 */
export function assertNodeModules({ childProcess }: INodeModules): void {
  if (childProcess.spawn === undefined) {
    throw new TypeError(
      "Running programs needs node:child_process, which this runtime doesn't have. @solidora/process/deterministic works everywhere",
    );
  }
}
