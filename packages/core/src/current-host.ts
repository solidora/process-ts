import type { HandleableSignal } from "./current-types.ts";
import type { ProcessSignal } from "./types.ts";

/** One of the two outputs of a program. */
export type OutputName = "output" | "errorOutput";

/** What our own program runs in: the system, or a simulation. */
export interface ICurrentHost {
  readonly args: readonly string[];
  /** The next piece of the input, or `undefined` at its end or once `cancelled` is aborted. */
  readPiece(cancelled: AbortSignal): Promise<Uint8Array | undefined>;
  /** Resolves once written. */
  print(name: OutputName, bytes: Uint8Array): Promise<void>;
  /** Calls `handler` for each `signal`, until the function returned is called. */
  listen(signal: HandleableSignal, handler: () => void | Promise<void>): () => void;
  /** What `promise` gives. The program doesn't end by itself before that. */
  waitFor<T>(promise: Promise<T>): Promise<T>;
  sendSignal(signal: ProcessSignal): void;
  exit(exitCode: number): never;
}
