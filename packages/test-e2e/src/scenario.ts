/*
 * Shared smoke checks: plain code, no test framework, so the same scenarios run on every runtime
 * and module format the package supports. Each scenario exports `done`, a promise settling once
 * its steps have run, as the shared runtime-floor workflow expects: Workers and browsers await
 * it; on Node, Bun and Deno a failed scenario leaves it rejected and unhandled, which exits
 * non-zero.
 */

import type { ProcessError, ProcessErrorReason } from "@solidora/process";

export function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`smoke check failed: ${message}`);
}

/** Checks `run` throws an error of class `type`. */
export function checkThrows(
  run: () => unknown,
  type: abstract new (...args: never[]) => Error,
  what: string,
): void {
  let outcome: unknown;
  try {
    run();
  } catch (error) {
    outcome = error;
  }
  check(outcome instanceof type, `${what}: expected a ${type.name}, got ${String(outcome)}`);
}

/** Checks `run` rejects with a `ProcessError` for `reason`. */
export async function checkRejects(
  run: () => Promise<unknown>,
  reason: ProcessErrorReason,
  what: string,
): Promise<void> {
  const outcome = await run().catch((error: unknown) => error);
  check(
    outcome instanceof Error && (outcome as ProcessError).reason === reason,
    `${what}: expected ${reason}, got ${String(outcome)}`,
  );
}

/** Runs the steps in order, naming the failed step in its error: export the result as `done`. */
export async function scenario(steps: Record<string, () => void | Promise<void>>): Promise<void> {
  for (const [name, step] of Object.entries(steps)) {
    try {
      await Promise.resolve().then(step);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  }
}
