import type { ProcessSignal } from "./types.ts";

/** Receives what a program prints, one piece at a time. */
export interface IPieceSink {
  /**
   * Takes `piece`. The next one waits for the promise returned, if there is one: it always
   * settles, and never rejects.
   */
  push(piece: Uint8Array): Promise<void> | undefined;
}

/** A file to write an output to. */
export interface IPathTarget {
  readonly path: string;
  readonly whenExists: "append" | "replace" | "throw";
}

/** What a program is started with. The same target twice stands for one destination. */
export interface IStartRequest {
  readonly program: string;
  readonly args: readonly string[];
  readonly currentDirectory: string | undefined;
  readonly environmentVariables: Readonly<Record<string, string>> | undefined;
  /** A file, `"fed"` through the program's `input`, or nothing. */
  readonly input: { readonly path: string } | "fed" | undefined;
  readonly output: IPathTarget | IPieceSink;
  readonly errorOutput: IPathTarget | IPieceSink;
  /** Whether the caller has any way to end the program or to send it signals. */
  readonly canSignal: boolean;
}

/** What feeds a program. */
export interface IProgramInput {
  /** Gives `false` once the program doesn't read any more. Never rejects. */
  write(bytes: Uint8Array): Promise<boolean>;
  end(): void;
}

/** A program that a host was asked to start. */
export interface IStartedProgram {
  /** There if the request says `"fed"`. */
  readonly input: IProgramInput | undefined;
  /** Whether it could be started, once known. Never rejects: `exit` tells why it couldn't. */
  readonly started: Promise<boolean>;
  /**
   * The exit code, once every piece it printed was pushed.
   * Rejects with a `ProcessError` if the program couldn't be started.
   */
  readonly exit: Promise<number>;
  /** Does nothing once the program has ended. */
  sendSignal(signal: ProcessSignal): void;
  /** Asks the program to end, then forces it to. */
  terminate(): void;
}

/** Where programs run: the system, or a simulation. */
export interface IProcessHost {
  /** Only throws for a mistake of the caller, such as a program a test forgot to declare. */
  start(request: IStartRequest): IStartedProgram;
}

/** Whether an output goes to a file. */
export const isPath = (target: IPathTarget | IPieceSink): target is IPathTarget => "path" in target;

const doNothing = (): void => {};

/** The program that `error` prevented from starting. */
export function neverStarted(error: unknown): IStartedProgram {
  return {
    input: undefined,
    started: Promise.resolve(false),
    exit: Promise.reject(error as Error),
    sendSignal: doNothing,
    terminate: doNothing,
  };
}
