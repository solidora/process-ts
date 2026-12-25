import { type IOpenFiles, openFiles } from "./arranged-files.ts";
import { ArrangedInput } from "./arranged-input.ts";
import type { IRun, RunEvent } from "./arranged-runs.ts";
import type { IProcessDuration, IProcessFilesystem, IProcessTimeSource } from "./arranged-types.ts";
import { concat, decode } from "./content.ts";
import { ProcessError, type ProcessErrorReason } from "./errors.ts";
import { feed } from "./feed.ts";
import type { IPieceSink, IProgramInput, IStartedProgram, IStartRequest } from "./host.ts";
import { SignalInbox } from "./signal-inbox.ts";
import { unlessAborted } from "./streams.ts";
import type { ProcessSignal } from "./types.ts";
import { describe } from "./validation.ts";

/** The events that wait for nothing from the caller. */
type ActiveEvent = Exclude<RunEvent, { readonly kind: "input" | "signal" }>;

/** What the test gave for paths and delays. */
export interface IArrangedSources {
  readonly filesystem: IProcessFilesystem | undefined;
  readonly time: IProcessTimeSource | undefined;
}

/** What a call does: one of these runs, the preferred one first, or a failure to start. */
export type ArrangedOutcome = readonly IRun[] | ProcessErrorReason;

/** The numbers of the signals on Linux: the first ones are the same everywhere. */
const SIGNAL_NUMBERS: Readonly<Record<ProcessSignal, number>> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGKILL: 9,
  SIGTERM: 15,
  SIGUSR1: 10,
  SIGUSR2: 12,
};

/** What a program gets between SIGTERM and SIGKILL. */
const KILL_DELAY: IProcessDuration = { seconds: 5 };

const awaitedBy = (run: IRun): ProcessSignal[] =>
  run.events.flatMap((event) => (event.kind === "signal" ? [event.signal] : []));

const startsWith = (bytes: Uint8Array, start: Uint8Array): boolean =>
  start.every((byte, index) => byte === bytes[index]);

const isSame = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length && startsWith(one, other);

const quote = (bytes: Uint8Array): string => describe(decode(bytes));

/** The first of `candidates` that expects `input`. */
function matchInput(program: string, candidates: readonly IRun[], input: Uint8Array): IRun {
  const run = candidates.find(
    (candidate) => candidate.input === undefined || isSame(candidate.input, input),
  );
  if (run !== undefined) return run;
  const expected = candidates.map((candidate) => quote(candidate.input as Uint8Array));
  throw new Error(
    `${describe(program)} received the input ${quote(input)}, but its arranged run expects ${expected.join(" or ")}`,
  );
}

/** One call of an arranged program. */
export class ArrangedProgram implements IStartedProgram {
  readonly input: IProgramInput | undefined;
  readonly exit: Promise<number>;
  readonly #request: IStartRequest;
  readonly #time: IProcessTimeSource | undefined;
  readonly #received = new ArrangedInput(() => this.#wake());
  #signals = new SignalInbox([]);
  /** Aborted at the end of the program, whatever ends it. */
  readonly #ended = new AbortController();
  #wake: () => void = () => {};
  #terminating = false;
  /** The exit code of the signal that ended it. */
  #killedWith: number | undefined;
  #failure: { readonly error: unknown } | undefined;

  constructor(request: IStartRequest, outcome: ArrangedOutcome, sources: IArrangedSources) {
    this.#request = request;
    this.#time = sources.time;
    if (request.input === "fed") this.input = this.#received;
    if (request.input === undefined) this.#received.end();
    if (typeof outcome !== "string") this.#signals = new SignalInbox(awaitedBy(outcome[0]));
    this.exit = this.#live(outcome, sources.filesystem);
  }

  sendSignal(signal: ProcessSignal): void {
    if (!this.#signals.accept(signal)) this.#kill(signal);
    this.#wake();
  }

  terminate(): void {
    if (this.#terminating) return;
    this.#terminating = true;
    this.sendSignal("SIGTERM");
    const kill = (): void => this.#kill("SIGKILL");
    if (this.#time !== undefined) void this.#wait(this.#time, KILL_DELAY).then(kill, kill);
  }

  #kill(signal: ProcessSignal): void {
    if (this.#ended.signal.aborted) return;
    this.#killedWith = 128 + SIGNAL_NUMBERS[signal];
    this.#end();
  }

  #fail(error: unknown): void {
    this.#failure ??= { error };
    this.#end();
  }

  #end(): void {
    this.#ended.abort();
    this.#wake();
  }

  /** From its start to its end. */
  async #live(
    outcome: ArrangedOutcome,
    filesystem: IProcessFilesystem | undefined,
  ): Promise<number> {
    const fail = (error: unknown): void => this.#fail(error);
    const files = await openFiles(this.#request, filesystem, fail);
    this.#receiveFrom(files.input);
    const exitCode = (await this.#play(outcome, files).catch(fail)) as number;
    this.#end();
    this.#received.close();
    await files.dispose();
    if (this.#failure !== undefined) throw this.#failure.error;
    return this.#killedWith ?? exitCode;
  }

  #receiveFrom(file: IOpenFiles["input"]): void {
    if (file === undefined) return;
    void feed(this.#received, file, this.#ended.signal, (error) => this.#fail(error));
  }

  async #play(outcome: ArrangedOutcome, files: IOpenFiles): Promise<number> {
    const run = await this.#choose(outcome);
    for (const event of run.events) {
      if (this.#ended.signal.aborted) break;
      await this.#happen(event, files);
    }
    return run.exitCode;
  }

  #choose(outcome: ArrangedOutcome): Promise<IRun> | IRun {
    if (typeof outcome === "string") {
      throw new ProcessError({ reason: outcome, program: this.#request.program });
    }
    return outcome[0].receivesAll ? this.#chooseByInput(outcome) : outcome[0];
  }

  /** The run that expects the input received, or any if the program is ended before that. */
  async #chooseByInput(candidates: readonly IRun[]): Promise<IRun> {
    const input = await this.#receiveAll();
    if (this.#ended.signal.aborted) return candidates[0];
    const run = matchInput(this.#request.program, candidates, input);
    if (!run.receivesAll) this.#received.restore(input);
    this.#signals = new SignalInbox(awaitedBy(run));
    return run;
  }

  async #happen(event: RunEvent, files: IOpenFiles): Promise<void> {
    if (event.kind === "input") await this.#receive(event.bytes);
    else if (event.kind === "signal") await this.#receiveSignal(event.signal);
    else await this.#act(event, files);
  }

  #act(event: ActiveEvent, files: IOpenFiles): Promise<void> {
    return event.kind === "delay"
      ? this.#wait(this.#time as IProcessTimeSource, event.delay)
      : this.#print(files[event.kind], event.bytes);
  }

  async #receiveAll(): Promise<Uint8Array> {
    const pieces: Uint8Array[] = [];
    await this.#until(() => {
      pieces.push(this.#received.take(Infinity));
      return this.#received.state.ended;
    });
    return concat(pieces);
  }

  async #receive(expected: Uint8Array): Promise<void> {
    let received = new Uint8Array();
    const isReceived = await this.#until(() => {
      const more = this.#received.take(expected.length - received.length);
      received = concat([received, more]) as typeof received;
      const isWrong = !startsWith(expected, received);
      return isWrong || received.length === expected.length || this.#received.state.ended;
    });
    if (isReceived && !isSame(received, expected)) {
      throw new Error(
        `${describe(this.#request.program)} received the input ${quote(received)}, but its arranged run expects ${quote(expected)}`,
      );
    }
  }

  async #receiveSignal(signal: ProcessSignal): Promise<void> {
    if (!this.#request.canSignal) {
      throw new Error(
        `The arranged run of ${describe(this.#request.program)} waits for ${signal}, but run() without the option signal can't send any: use streamRun()`,
      );
    }
    await this.#until(() => this.#signals.take(signal));
  }

  async #print(sink: IPieceSink, bytes: Uint8Array): Promise<void> {
    if (bytes.length === 0) return;
    await unlessAborted(Promise.resolve(sink.push(bytes.slice())), this.#ended.signal);
  }

  #wait({ scheduler }: IProcessTimeSource, delay: IProcessDuration): Promise<void> {
    const { signal } = this.#ended;
    return unlessAborted(scheduler.timers.wait(delay, { signal }), signal);
  }

  /** Whether `isReady` was true before the end of the program. */
  async #until(isReady: () => boolean): Promise<boolean> {
    while (!this.#ended.signal.aborted) {
      if (isReady()) return true;
      await this.#waitForChange();
    }
    return false;
  }

  /** Waits for an input or a signal. */
  async #waitForChange(): Promise<void> {
    if (this.#terminating) {
      // It ignores the request to end: after a while, the system forces it to.
      this.#kill("SIGKILL");
      return;
    }
    await new Promise<void>((resolve) => {
      this.#wake = resolve;
    });
  }
}
