import type { ISequenceOptions } from "@solidora/core";
import type { ProcessErrorReason } from "./errors.ts";
import type { IDisposableStream, IWritableStream, OneOf } from "./streams.ts";
import type { ProcessContent, ProcessSignal } from "./types.ts";

/** A duration, as `@solidora/time` takes them: its parts add up. */
export interface IProcessDuration {
  /** 1000 of them make a second. */
  readonly milliseconds?: number;
  /** 60 of them make a minute. */
  readonly seconds?: number;
  /** 60 of them make an hour. */
  readonly minutes?: number;
  /** 24 of them make a day. */
  readonly hours?: number;
}

/** Waits until exactly this is received, even in several pieces. Anything else throws. */
export interface IInputEvent {
  /** What must be received, after what the previous events received. */
  readonly input: ProcessContent;
}

/**
 * Waits until this signal is received. One received earlier is kept until then. One that no event
 * left waits for ends the program with 128 + its number, as the system does.
 */
export interface ISignalEvent {
  /** Any but `"SIGKILL"`, which a program never sees. */
  readonly signal: Exclude<ProcessSignal, "SIGKILL">;
}

/** Lets time pass, as the time source says. */
export interface IDelayEvent {
  /** How long until the next event. */
  readonly delay: IProcessDuration;
}

/** Prints. */
export interface IOutputEvent {
  /** One piece of the output. */
  readonly output: ProcessContent;
}

/** Prints an error or a warning. */
export interface IErrorOutputEvent {
  /** One piece of the error output. */
  readonly errorOutput: ProcessContent;
}

/** Exactly one thing that happens: the order is only ever the order of the list. */
export type ProcessEvent = OneOf<IInputEvent | ISignalEvent | IOutputEvent | IErrorOutputEvent> & {
  readonly delay?: never;
};

/** The same, or a delay: only once `withTimeSource()` was called. */
export type TimedProcessEvent =
  | ProcessEvent
  | (IDelayEvent & { readonly [K in "input" | "signal" | "output" | "errorOutput"]?: never });

/** What all arranged runs have in common. */
export interface IArrangedRunBase {
  /** The arguments expected, exactly. Without it, any are accepted. */
  readonly args?: readonly string[];
  /** Default 0. Not used when a signal ends the program. */
  readonly exitCode?: number;
}

/** Everything is received, then everything is printed. */
export interface IWholeArrangedRun extends IArrangedRunBase {
  /** The whole input expected. Without it, any is accepted. */
  readonly input?: ProcessContent;
  /** What the program prints. Default: nothing. */
  readonly output?: ProcessContent;
  /** The errors and warnings it prints, after `output`. Default: nothing. */
  readonly errorOutput?: ProcessContent;
  /** Tells the order of what happens instead: not with the others. */
  readonly eventSequence?: never;
}

/** What happens, in order, e.g. for a program that asks questions, or runs until a signal. */
export interface ISequencedArrangedRun<TEvent = ProcessEvent> extends IArrangedRunBase {
  /** One thing per event. The program ends by itself after the last one. */
  readonly eventSequence: readonly TEvent[];
  /** An event instead. */
  readonly input?: never;
  /** An event instead. */
  readonly output?: never;
  /** An event instead. */
  readonly errorOutput?: never;
}

/** One run of a program: what it expects to receive, and what it gives back. */
export type ArrangedRun<TEvent = ProcessEvent> = IWholeArrangedRun | ISequencedArrangedRun<TEvent>;

declare const runsState: unique symbol;

/** What a program does: fixed runs, a sequence of runs, or a failure. Never two of them. */
export interface IArrangedRunsOptions<TEvent = ProcessEvent> {
  /** Type-only mark: a program with nothing declared doesn't compile. */
  readonly [runsState]?: "none";
  /**
   * The run of every call that matches its `args` and `input`, in any order. Can be called several
   * times: a run with `args` comes before one without, then the last declared wins.
   * @throws {TypeError} If `run` is invalid.
   */
  withFixedRun(run: ArrangedRun<TEvent>): IFixedArrangedRunsOptions<TEvent>;
  /**
   * One run per call, in order. A call with other `args` or another `input` throws.
   * @throws {TypeError} If a run or an option is invalid.
   * @throws {RangeError} If `runs` is empty and `whenExhausted` is `"cycle"` or `"repeatLast"`.
   */
  withRunSequence(
    runs: readonly ArrangedRun<TEvent>[],
    options?: ISequenceOptions,
  ): IDeclaredArrangedRunsOptions;
  /**
   * The program can't be started: every call throws a `ProcessError` with this reason.
   * @throws {TypeError} If `reason` is not one of a `ProcessError`.
   */
  withFailure(reason: ProcessErrorReason): IDeclaredArrangedRunsOptions;
}

/** What a program does is declared: nothing more to add. */
export interface IDeclaredArrangedRunsOptions {
  /** Type-only mark. */
  readonly [runsState]?: "declared";
}

/** What a program does is declared: only more fixed runs can be added. */
export interface IFixedArrangedRunsOptions<
  TEvent = ProcessEvent,
> extends IDeclaredArrangedRunsOptions {
  /** Adds a fixed run, for other `args` or another `input`. */
  withFixedRun(run: ArrangedRun<TEvent>): IFixedArrangedRunsOptions<TEvent>;
}

/** What a `path` needs in tests, such as an arranged provider of `@solidora/filesystem`. */
export interface IProcessFilesystem {
  /** The operations on files. */
  readonly file: {
    /** Reads a file piece by piece. */
    readonly streamRead: (
      path: string,
      options: { readonly as: "bytes" },
    ) => IDisposableStream<Uint8Array>;
    /** Writes a file piece by piece. */
    readonly streamWrite: (
      path: string,
      options: { readonly whenExists: "append" | "replace" | "throw" },
    ) => IWritableStream;
  };
}

/** What a `delay` needs in tests, such as a manual provider of `@solidora/time`. */
export interface IProcessTimeSource {
  /** Where the timers are. */
  readonly scheduler: {
    /** The timers that the test makes pass. */
    readonly timers: {
      /** Waits for `delay` to pass, or rejects once `signal` is aborted. */
      wait(delay: IProcessDuration, options?: { readonly signal?: AbortSignal }): Promise<void>;
    };
  };
}

/** `asArranged()`'s options. With a time source, `TEvent` includes delays. */
export interface IArrangedProcessOptions<TEvent = ProcessEvent> {
  /**
   * Declares what one program does, e.g.
   * `forProcess("git", (git) => git.withFixedRun({ output: "clean" }))`. Running a program that
   * was not declared throws: a test never starts a real one.
   * @throws {TypeError} If `program` is invalid or was already declared, or `configure` is not a
   * function declaring what it does.
   */
  forProcess(
    program: string,
    configure: (runs: IArrangedRunsOptions<TEvent>) => IDeclaredArrangedRunsOptions,
  ): IArrangedProcessOptions<TEvent>;
  /**
   * Where every `path` is read and written. Without it, a call with a `path` throws. The last call
   * wins.
   * @throws {TypeError} If `filesystem` has no `file.streamRead` and `file.streamWrite`.
   */
  withFilesystemSource(filesystem: IProcessFilesystem): IArrangedProcessOptions<TEvent>;
  /**
   * What makes every `delay` pass: the test moves its clock. To be called before the
   * `forProcess()` that use a `delay`, which don't compile otherwise. The last call wins.
   * @throws {TypeError} If `time` has no `scheduler.timers.wait`.
   */
  withTimeSource(time: IProcessTimeSource): IArrangedProcessOptions<TimedProcessEvent>;
}
