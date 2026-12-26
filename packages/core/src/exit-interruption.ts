/**
 * What `current.exit()` throws in tests, to stop the code where it would end in production. It is
 * no failure: it extends `Error` for its stack, and for test runners to show it well.
 */
export class ProcessExitInterruption extends Error {
  /** Always `"ProcessExitInterruption"`. */
  override readonly name = "ProcessExitInterruption";
  /** How the program ended: what `exit()` was given, or 128 + the number of a signal. */
  readonly exitCode: number;

  /** Tells that the program ended with `exitCode`. */
  constructor(exitCode: number) {
    super(
      `The program exited with the code ${exitCode}. If a catch received this, move exit() out of its try`,
    );
    this.exitCode = exitCode;
  }
}
