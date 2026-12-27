import type { IAsyncDisposable, IDisposableStream, IWritableStream, OneOf } from "./streams.ts";

/** What a program reads or prints. Text is UTF-8. */
export type ProcessContent = string | Uint8Array;

/** An input given whole. */
export interface IContentInput {
  /** Sent as it is, then the input ends. */
  readonly content: ProcessContent;
}

/** An input read from a file. */
export interface IPathInput {
  /** The file, absolute or relative to the current directory of the caller. */
  readonly path: string;
}

/** An input sent piece by piece. */
export interface IStreamInput {
  /**
   * The pieces, e.g. what `file.streamRead` of `@solidora/filesystem` returns. Disposed of at the
   * end of the program, even if it didn't read them all.
   */
  readonly stream: AsyncIterable<ProcessContent> | IDisposableStream<ProcessContent>;
}

/** What a program reads: exactly one of `{ content }`, `{ path }` and `{ stream }`. */
export type ProcessInput = OneOf<IContentInput | IPathInput | IStreamInput>;

/** An output written to a file. */
export interface IPathOutput {
  /** The file, created if needed: absolute, or relative to the current directory of the caller. */
  readonly path: string;
  /**
   * What to do when the file exists: `"append"` to its end (default), `"replace"` its content, or
   * `"throw"` a `ProcessError` whose reason is `"fileAlreadyExists"`, without starting the program.
   */
  readonly whenExists?: "append" | "replace" | "throw";
}

/** An output given piece by piece. */
export interface IStreamOutput {
  /**
   * Receives the pieces as they come, e.g. what `file.streamWrite` of `@solidora/filesystem`
   * returns. Disposed of at the end of the program.
   */
  readonly stream: IWritableStream;
}

/** Where what a program prints goes: exactly one of `{ path }` and `{ stream }`. */
export type ProcessOutput = OneOf<IPathOutput | IStreamOutput>;

/** What the options of `run` and `streamRun` have in common. */
export interface IProcessOptions {
  /** What the program reads. Default: nothing, which the program knows at once. */
  readonly input?: ProcessInput;
  /** Where what the program prints goes. Default: `output` of what the method returns. */
  readonly output?: ProcessOutput;
  /**
   * Where its errors and warnings go. Default: `errorOutput` of what the method returns. It can be
   * the same path or stream as `output`: a path then gets both in the order they are printed, a
   * stream in nearly that order.
   */
  readonly errorOutput?: ProcessOutput;
  /** Where the program runs. Default: the current directory of the caller. */
  readonly currentDirectory?: string;
  /** Added to the environment variables of the caller, replacing those of the same name. */
  readonly environmentVariables?: Readonly<Record<string, string>>;
  /**
   * Terminates the program once aborted, as `dispose` does: the call then throws the signal's
   * reason as is, after the program has ended.
   */
  readonly signal?: AbortSignal;
}

/** Each format `run` returns the outputs as. */
export interface ProcessFormats {
  /** Text decoded as UTF-8. As in Node, invalid bytes become U+FFFD. */
  text: string;
  /** The raw content. */
  bytes: Uint8Array;
}

/** The name of a format `run` returns the outputs as. */
export type ProcessFormat = keyof ProcessFormats;

/** Each format `streamRun` gives the outputs as, and what one piece then is. */
export interface ProcessStreamFormats {
  /** Pieces of text, decoded as `run` does. A character is never cut in two. */
  text: string;
  /** Pieces of the raw content. */
  bytes: Uint8Array;
  /** One line of text at a time, without its `\n` or `\r\n`. */
  lines: string;
}

/** The name of a format `streamRun` gives the outputs as. */
export type ProcessStreamFormat = keyof ProcessStreamFormats;

/** Options of `run`. */
export interface IProcessRunOptions extends IProcessOptions {
  /** The format of `output` and `errorOutput` in the result. Default `"text"`. */
  readonly as?: ProcessFormat;
}

/** Options of `streamRun`. */
export interface IProcessStreamRunOptions extends IProcessOptions {
  /** The format of the pieces of `output` and `errorOutput`. Default `"text"`. */
  readonly as?: ProcessStreamFormat;
}

/** `TOptions`, without the keys `TAllowed` doesn't have: a type parameter alone accepts them. */
export type Exactly<TOptions, TAllowed> = TOptions & {
  readonly [K in Exclude<keyof TOptions, keyof TAllowed>]: never;
};

/** The format `TOptions` asks for: also the default one if its type doesn't tell. */
type FormatOf<TOptions> = TOptions extends { readonly as: infer F }
  ? F
  : "as" extends keyof TOptions
    ? Exclude<TOptions["as"], undefined> | "text"
    : "text";

/**
 * `TName`, unless `TOptions` sends it elsewhere. Optional when the type of the options doesn't
 * tell.
 */
export type Collected<TOptions, TName extends string, T> = TOptions extends {
  readonly [N in TName]: ProcessOutput;
}
  ? unknown
  : TName extends keyof TOptions
    ? { readonly [N in TName]?: T }
    : { readonly [N in TName]: T };

/** How a program ended. */
export interface IProcessExit {
  /**
   * 0 is success, by convention. A program that a signal ended gives 128 + the number of the
   * signal, as in a shell: 143 when it was terminated.
   */
  readonly exitCode: number;
}

/** What `run` gives: `output` and `errorOutput` are there unless the options send them elsewhere. */
export type ProcessRunResult<TOptions = unknown> = IProcessExit &
  Collected<TOptions, "output", ProcessFormats[FormatOf<TOptions> & ProcessFormat]> &
  Collected<TOptions, "errorOutput", ProcessFormats[FormatOf<TOptions> & ProcessFormat]>;

/** Runs programs. */
export interface IProcessRunner {
  /**
   * Runs a program and waits for its end: `await runner.run("git", ["status"])`. It runs without a
   * shell, so its arguments reach it exactly as given. Any exit code is a result, not an error.
   * @throws {ProcessError} If the program can't be started.
   */
  readonly run: <const TOptions extends IProcessRunOptions = Record<never, never>>(
    program: string,
    args?: readonly string[],
    options?: Exactly<TOptions, IProcessRunOptions>,
  ) => Promise<ProcessRunResult<TOptions>>;
}

/**
 * A signal to send to a program: `"SIGTERM"` asks it to end, `"SIGKILL"` ends it by force,
 * `"SIGINT"` interrupts it as Ctrl+C does, `"SIGHUP"` tells it that its terminal is gone, or for
 * many servers to reload, and each program chooses what `"SIGUSR1"` and `"SIGUSR2"` do.
 */
export type ProcessSignal = "SIGTERM" | "SIGKILL" | "SIGINT" | "SIGHUP" | "SIGUSR1" | "SIGUSR2";

/** A program that was started, and may still be running. */
export interface IRunningProcess extends IAsyncDisposable {
  /**
   * Waits for the program to end by itself, and for what it printed to be in the paths and streams
   * of the options. It doesn't wait for `output` and `errorOutput` to be read. Every call gives the
   * same answer. Any exit code is a result, not an error.
   */
  readonly waitForExit: () => Promise<IProcessExit>;
  /**
   * Sends a signal to the program. Does nothing once it has ended. Windows has no signals: there,
   * `"SIGTERM"`, `"SIGKILL"` and `"SIGINT"` end the program by force, and the others throw.
   */
  readonly sendSignal: (signal: ProcessSignal) => void;
  /**
   * Terminates the program if it is still running, and waits for its end: sends `"SIGTERM"`, then
   * `"SIGKILL"` if it is still running 5 seconds later. It never throws: `waitForExit` does.
   */
  readonly dispose: () => Promise<void>;
}

/**
 * What `streamRun` gives: `output` and `errorOutput` are there unless the options send them
 * elsewhere. Each can be read once. What the program prints is kept in memory until the first
 * piece is read, so an output that nobody reads never blocks the program.
 */
export type RunningProcess<TOptions = unknown> = IRunningProcess &
  Collected<
    TOptions,
    "output",
    IDisposableStream<ProcessStreamFormats[FormatOf<TOptions> & ProcessStreamFormat]>
  > &
  Collected<
    TOptions,
    "errorOutput",
    IDisposableStream<ProcessStreamFormats[FormatOf<TOptions> & ProcessStreamFormat]>
  >;

/** Runs programs piece by piece. */
export interface IProcessStreamRunner {
  /**
   * Starts a program, to follow it while it runs:
   * `const build = await runner.streamRun("npm", ["run", "build"])`. Waits for its start only:
   * `waitForExit` waits for its end.
   * @throws {ProcessError} If the program can't be started.
   */
  readonly streamRun: <const TOptions extends IProcessStreamRunOptions = Record<never, never>>(
    program: string,
    args?: readonly string[],
    options?: Exactly<TOptions, IProcessStreamRunOptions>,
  ) => Promise<RunningProcess<TOptions>>;
}

/** Runs any program, with any arguments: the same operations in every mode. */
export interface IProcessRunnerProvider extends IProcessRunner, IProcessStreamRunner {}

/**
 * What surrounds a program: where it runs, and its environment variables. Whoever creates an
 * `IProcessProvider` chooses it, with the program and its arguments.
 */
export type ProcessConfiguration = Pick<
  IProcessOptions,
  "currentDirectory" | "environmentVariables"
>;

/**
 * What each call of an `IProcessProvider` can still choose. An array has none of these options, so
 * TypeScript would accept one without `length`: the arguments are already known.
 */
export type ProcessCallOptions<TOptions extends IProcessOptions> = Omit<
  TOptions,
  keyof ProcessConfiguration
> & {
  /** Refuses an array. */
  readonly length?: never;
};

/**
 * One program with its arguments, already configured: the code that receives it only runs it. The
 * same operations in every mode.
 */
export interface IProcessProvider {
  /** The name or the path that it was created with, e.g. for a message. */
  readonly program: string;
  /** The arguments that it was created with, e.g. for a message. */
  readonly args: readonly string[];
  /**
   * Runs the program and waits for its end: `await formatter.run()`. Any exit code is a result, not
   * an error.
   * @throws {ProcessError} If the program can't be started.
   */
  readonly run: <
    const TOptions extends ProcessCallOptions<IProcessRunOptions> = Record<never, never>,
  >(
    options?: Exactly<TOptions, ProcessCallOptions<IProcessRunOptions>>,
  ) => Promise<ProcessRunResult<TOptions>>;
  /**
   * Starts the program, to follow it while it runs: `await using running = await server.streamRun()`.
   * Waits for its start only: `waitForExit` waits for its end.
   * @throws {ProcessError} If the program can't be started.
   */
  readonly streamRun: <
    const TOptions extends ProcessCallOptions<IProcessStreamRunOptions> = Record<never, never>,
  >(
    options?: Exactly<TOptions, ProcessCallOptions<IProcessStreamRunOptions>>,
  ) => Promise<RunningProcess<TOptions>>;
}
