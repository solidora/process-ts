/** The Node modules the native provider runs on. */
export interface INodeModules {
  readonly childProcess: Pick<typeof import("node:child_process"), "spawn">;
  readonly fs: typeof import("node:fs");
  readonly os: Pick<typeof import("node:os"), "constants">;
  readonly process: Pick<typeof import("node:process"), "env" | "platform" | "versions">;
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
