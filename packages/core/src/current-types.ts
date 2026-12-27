import type { IDisposableStream, IWritableStream } from "./streams.ts";
import type { ProcessFormats, ProcessSignal, ProcessStreamFormats } from "./types.ts";

/** Options to read a whole content. */
export interface IReadOptions<TFormat extends keyof ProcessFormats = "text"> {
  /** What it is given as. Default `"text"`. */
  readonly as?: TFormat;
}

/** Options to read a content piece by piece. */
export interface IStreamReadOptions<TFormat extends keyof ProcessStreamFormats = "text"> {
  /** What each piece is given as. Default `"text"`. */
  readonly as?: TFormat;
}

/**
 * What our program reads. What was read is not given again: each read goes on after the previous
 * one, which must be over.
 */
export interface ICurrentProcessInput {
  /** Reads everything that is left, until the end of the input. */
  readonly read: <TFormat extends keyof ProcessFormats = "text">(
    options?: IReadOptions<TFormat>,
  ) => Promise<ProcessFormats[TFormat]>;
  /**
   * Reads piece by piece, as they come: `for await (const line of input.streamRead({ as: "lines" }))`.
   * After a loop left early, the next read starts at the next piece, or at the next line.
   */
  readonly streamRead: <TFormat extends keyof ProcessStreamFormats = "text">(
    options?: IStreamReadOptions<TFormat>,
  ) => IDisposableStream<ProcessStreamFormats[TFormat]>;
}

/** Where our program prints. */
export interface ICurrentProcessOutput {
  /** Prints `content`, and waits until it is written: to do before `exit()`. */
  readonly write: (content: string | Uint8Array) => Promise<void>;
  /**
   * A stream that prints here, e.g. for the outputs of a started program:
   * `{ output: { stream: current.output.streamWrite() } }`. Disposing of it leaves the output open.
   */
  readonly streamWrite: () => IWritableStream;
}

/** A signal that a program can handle: none can handle `"SIGKILL"`. */
export type HandleableSignal = Exclude<ProcessSignal, "SIGKILL">;

/** A handler of signals, until it is disposed of. */
export interface ISignalSubscription {
  /** Stops handling the signals. Without any handler left, a signal has its default effect again. */
  readonly dispose: () => void;
  /** The same as `dispose`, for `using`. */
  readonly [Symbol.dispose]: () => void;
}

/** Receives the signals sent to our program. */
export interface ICurrentProcessSignalReceiver {
  /**
   * Calls `handler` with each signal received among `signals`, which then have no other effect:
   * with a handler for `"SIGINT"`, Ctrl+C no longer ends the program.
   */
  readonly onSignal: <const TSignal extends HandleableSignal>(
    signals: TSignal | readonly TSignal[],
    handler: (signal: TSignal) => void | Promise<void>,
  ) => ISignalSubscription;
  /** Waits for one of `signals`, and gives the one received. Handles them only until then. */
  readonly waitForSignal: <const TSignal extends HandleableSignal>(
    signals: TSignal | readonly TSignal[],
  ) => Promise<TSignal>;
}

/** Our own program: what a started one has, seen from the inside. */
export interface ICurrentProcessProvider extends ICurrentProcessSignalReceiver {
  /** What the program was started with, after the runtime and the script. */
  readonly args: readonly string[];
  /** What it reads. */
  readonly input: ICurrentProcessInput;
  /** Where it prints. */
  readonly output: ICurrentProcessOutput;
  /** Where it prints errors and warnings. */
  readonly errorOutput: ICurrentProcessOutput;
  /** Sends a signal to our own program. */
  readonly sendSignal: (signal: ProcessSignal) => void;
  /**
   * Ends the program, with 0 by default. Doesn't wait for what is still being printed: await it
   * before.
   *
   * Avoid calling it inside a `try`, a `catch` or a `finally`: choose the exit code there, and exit
   * after. In tests, it stops the code by throwing, which such a block could catch.
   */
  readonly exit: (exitCode?: number) => never;
}
