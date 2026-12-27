import type { ICurrentRun, RunEvent } from "./arranged-runs.ts";
import type { IProcessDuration, IProcessTimeSource } from "./arranged-types.ts";
import { Changes } from "./changes.ts";
import { quote, startsWith } from "./content.ts";
import type { ICurrentHost, OutputName } from "./current-host.ts";
import type { HandleableSignal } from "./current-types.ts";
import { ProcessExitInterruption } from "./exit-interruption.ts";
import { exitCodeOf } from "./signal-inbox.ts";
import { Collector } from "./sinks.ts";
import { unlessAborted } from "./streams.ts";
import type { IProcessExit, ProcessSignal } from "./types.ts";

type Handler = () => void | Promise<void>;

interface IListener {
  readonly signal: HandleableSignal;
  readonly handler: Handler;
}

/** The program that a test declared for the code under test to be in. */
export class ArrangedCurrentHost implements ICurrentHost {
  readonly #run: ICurrentRun | undefined;
  readonly #time: IProcessTimeSource | undefined;
  readonly #changes = new Changes();
  readonly #printed = { output: new Collector(), errorOutput: new Collector() } as const;
  /** How much of each output the events have waited for. */
  readonly #expected = { output: 0, errorOutput: 0 };
  readonly #ended = new AbortController();
  readonly #exit: Promise<IProcessExit>;
  #settleExit!: (exit: IProcessExit | Promise<never>) => void;
  /** What came, and wasn't read yet. */
  #incoming: Uint8Array | undefined;
  #isInputOver = false;
  #listeners: readonly IListener[] = [];
  /** Why nothing more can be done. */
  #over: { readonly error: unknown } | undefined;

  constructor(run: ICurrentRun | undefined, time: IProcessTimeSource | undefined) {
    this.#run = run;
    this.#time = time;
    this.#exit = new Promise((resolve) => {
      this.#settleExit = resolve;
    });
    // Whoever waits for it gets its error, but no one may.
    this.#exit.catch(() => {});
    if (run !== undefined) void this.#play(run.events);
  }

  get args(): readonly string[] {
    return this.#declared().args;
  }

  async readPiece(cancelled: AbortSignal): Promise<Uint8Array | undefined> {
    this.#assertRunning();
    const isReady = (): boolean => this.#incoming !== undefined || this.#isInputOver;
    await unlessAborted(this.#changes.until(isReady), cancelled);
    if (cancelled.aborted) return undefined;
    const piece = this.#incoming;
    this.#incoming = undefined;
    this.#changes.notify();
    // Copied: the caller may change what it gets.
    return piece?.slice();
  }

  async print(name: OutputName, bytes: Uint8Array): Promise<void> {
    this.#assertRunning();
    this.#printed[name].push(bytes.slice());
    this.#changes.notify();
    // The event that waited for something else has just ended the run.
    this.assertNotOver();
  }

  listen(signal: HandleableSignal, handler: Handler): () => void {
    this.#assertRunning();
    const listener = { signal, handler };
    this.#listeners = [...this.#listeners, listener];
    this.#changes.notify();
    return () => {
      this.#listeners = this.#listeners.filter((other) => other !== listener);
    };
  }

  waitFor<T>(promise: Promise<T>): Promise<T> {
    return Promise.race([promise, this.#changes.until(() => false) as Promise<never>]);
  }

  sendSignal(signal: ProcessSignal): void {
    this.#assertRunning();
    if (signal === "SIGKILL" || !this.#isHandled(signal)) this.exit(exitCodeOf(signal));
    // As in the system: handled after the current code, not in the middle of it.
    void Promise.resolve().then(() => this.#deliver(signal));
  }

  exit(exitCode: number): never {
    this.#assertRunning();
    const error = new ProcessExitInterruption(exitCode);
    this.#settleExit(Object.freeze({ exitCode }));
    this.#end(error);
    throw error;
  }

  /** @throws What ended the program, if it has ended. */
  assertNotOver(): void {
    if (this.#over !== undefined) throw this.#over.error;
  }

  /** Everything printed so far. */
  printedTo(name: OutputName): Uint8Array {
    this.#declared();
    return this.#printed[name].bytes();
  }

  async waitForExit(): Promise<IProcessExit> {
    this.#declared();
    return this.#exit;
  }

  #declared(): ICurrentRun {
    if (this.#run === undefined) {
      throw new Error(
        "The current program was not arranged: declare what it receives with forCurrentProcess((current) => current.withFixedRun({ ... }))",
      );
    }
    return this.#run;
  }

  #assertRunning(): void {
    this.#declared();
    this.assertNotOver();
  }

  #end(error: unknown): void {
    this.#over = { error };
    this.#ended.abort();
    this.#changes.stop(error);
  }

  /** The run can't go on: the test or the code is wrong. */
  #fail(error: unknown): void {
    if (this.#over !== undefined) return;
    this.#settleExit(Promise.reject(error as Error));
    this.#end(error);
  }

  async #play(events: readonly RunEvent[]): Promise<void> {
    try {
      for (const event of events) await this.#happen(event);
      this.#isInputOver = true;
      this.#changes.notify();
    } catch (error) {
      this.#fail(error);
    }
  }

  #happen(event: RunEvent): Promise<void> {
    if (event.kind === "input") return this.#giveInput(event.bytes);
    if (event.kind === "signal") return this.#giveSignal(event.signal);
    return this.#waitFor(event);
  }

  /** The events that bring nothing to the code. */
  #waitFor(event: Exclude<RunEvent, { readonly kind: "input" | "signal" }>): Promise<void> {
    return event.kind === "delay"
      ? this.#wait(event.delay)
      : this.#waitForOutput(event.kind, event.bytes);
  }

  #giveInput(bytes: Uint8Array): Promise<void> {
    if (bytes.length > 0) this.#incoming = bytes;
    this.#changes.notify();
    return this.#changes.until(() => this.#incoming === undefined);
  }

  async #giveSignal(signal: HandleableSignal): Promise<void> {
    await this.#changes.until(() => this.#isHandled(signal));
    this.#deliver(signal);
  }

  async #wait(delay: IProcessDuration): Promise<void> {
    const { signal } = this.#ended;
    const { scheduler } = this.#time as IProcessTimeSource;
    await unlessAborted(scheduler.timers.wait(delay, { signal }), signal);
  }

  #waitForOutput(name: OutputName, expected: Uint8Array): Promise<void> {
    const start = this.#expected[name];
    this.#expected[name] += expected.length;
    return this.#changes.until(() => {
      const printed = this.#printed[name].bytes().subarray(start, start + expected.length);
      if (startsWith(expected, printed)) return printed.length === expected.length;
      this.#fail(
        new Error(
          `The current program printed ${quote(printed)}, but its arranged run expects ${quote(expected)}`,
        ),
      );
      return false;
    });
  }

  #isHandled(signal: ProcessSignal): boolean {
    return this.#listeners.some((listener) => listener.signal === signal);
  }

  #deliver(signal: ProcessSignal): void {
    for (const listener of this.#listeners) {
      if (listener.signal === signal) void this.#handle(listener.handler);
    }
  }

  /** What goes wrong in a handler has no one to tell: it ends the program, as in the system. */
  async #handle(handler: Handler): Promise<void> {
    if (this.#over !== undefined) return;
    try {
      await handler();
    } catch (error) {
      this.#fail(error);
    }
  }
}
