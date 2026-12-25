import type { ICall, InputSource, OutputTarget } from "./call.ts";
import { feed } from "./feed.ts";
import {
  type IPathTarget,
  type IPieceSink,
  type IProcessHost,
  type IStartedProgram,
  type IStartRequest,
  neverStarted,
} from "./host.ts";
import { StreamSink } from "./sinks.ts";
import type { IProcessExit } from "./types.ts";

/** A call under way. */
export interface ILaunched extends Pick<IStartedProgram, "sendSignal" | "terminate"> {
  /**
   * How the program ended, once its streams are disposed of. Rejects with the first thing that
   * went wrong: the start, a stream of the caller, or an abort.
   */
  readonly finished: Promise<IProcessExit>;
}

/** What `launch` keeps in the place of outputs the options don't send elsewhere. */
export interface IDefaultSinks {
  readonly output: IPieceSink;
  readonly errorOutput: IPieceSink;
}

type FedStream = Extract<InputSource, { readonly stream: unknown }>["stream"];

/** The streams a call was given. */
class CallStreams {
  readonly input: FedStream | undefined;
  readonly #sinks: Map<OutputTarget, StreamSink> = new Map();
  readonly #onError: (error: unknown) => void;

  constructor(input: InputSource | undefined, onError: (error: unknown) => void) {
    if (input !== undefined && "stream" in input) this.input = input.stream;
    this.#onError = onError;
  }

  /** Where a host sends an output: the same for the same `target`. */
  toSink(target: OutputTarget | undefined, unsent: IPieceSink): IPathTarget | IPieceSink {
    if (target === undefined) return unsent;
    if (!("stream" in target)) return target;
    const sink = this.#sinks.get(target) ?? new StreamSink(target.stream, this.#onError);
    this.#sinks.set(target, sink);
    return sink;
  }

  /** Disposes of each of them, whatever happens to the others. */
  async dispose(): Promise<void> {
    const closeInput = async (): Promise<void> => this.input?.dispose?.();
    const closing = [closeInput(), ...[...this.#sinks.values()].map((sink) => sink.finish())];
    for (const result of await Promise.allSettled(closing)) {
      if (result.status === "rejected") this.#onError(result.reason);
    }
  }
}

/** Follows `program` to its end, which `signal` may cause, and gives its exit code. */
async function follow(
  program: IStartedProgram,
  input: FedStream | undefined,
  signal: AbortSignal | undefined,
  fail: (error: unknown) => void,
): Promise<number> {
  const ended = new AbortController();
  const abort = (): void => fail(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const feeding =
    program.input !== undefined && input !== undefined
      ? feed(program.input, input, ended.signal, fail)
      : undefined;
  try {
    return await program.exit;
  } finally {
    signal?.removeEventListener("abort", abort);
    ended.abort();
    await feeding;
  }
}

const toStartInput = (input: InputSource | undefined): IStartRequest["input"] =>
  input !== undefined && "stream" in input ? "fed" : input;

/**
 * Starts the program of `call` on `host`, and sees to its streams until its end.
 * @throws What `host` throws for a mistake of the caller.
 */
export function launch(
  host: IProcessHost,
  call: ICall<unknown>,
  unsent: IDefaultSinks,
  canSignal: boolean,
): ILaunched {
  const { input, signal } = call;
  let failure: { readonly error: unknown } | undefined;
  const fail = (error: unknown): void => {
    failure ??= { error };
    program.terminate();
  };
  const streams = new CallStreams(input, fail);
  // Made even for a program that won't start: their streams are disposed of all the same.
  const request = {
    ...call,
    input: toStartInput(input),
    output: streams.toSink(call.output, unsent.output),
    errorOutput: streams.toSink(call.errorOutput, unsent.errorOutput),
    canSignal,
  };
  let program: IStartedProgram;
  try {
    program = signal?.aborted ? neverStarted(signal.reason) : host.start(request);
  } catch (error) {
    void streams.dispose();
    throw error;
  }

  const finish = async (): Promise<IProcessExit> => {
    const exitCode = await follow(program, streams.input, signal, fail).catch(fail);
    await streams.dispose();
    if (failure !== undefined) throw failure.error;
    return Object.freeze({ exitCode: exitCode as number });
  };

  const finished = finish();
  // Whoever waits for the end gets the error: not waiting for it is no reason to crash.
  finished.catch(() => {});
  return {
    finished,
    sendSignal: (sent) => program.sendSignal(sent),
    terminate: () => program.terminate(),
  };
}
