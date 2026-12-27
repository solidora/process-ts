import type { ISequenceOptions } from "@solidora/core";
import { ArrangedCurrentHost } from "./arranged-current-host.ts";
import { createArrangedCurrentProcess } from "./arranged-current-process.ts";
import { ArrangedHost } from "./arranged-host.ts";
import {
  hasDelay,
  hasDelayEvent,
  type ICurrentRun,
  type ProgramPlan,
  readCurrentRun,
  readPlan,
  RunsOptions,
} from "./arranged-runs.ts";
import type {
  IArrangedCurrentProcessOptions,
  IArrangedCurrentProcessProvider,
  IArrangedProcessOptions,
  IArrangedProcessRunnerOptions,
  IDeclaredArrangedRunsOptions,
  IDeclaredCurrentRunOptions,
  IProcessFilesystem,
  IProcessTimeSource,
} from "./arranged-types.ts";
import { readCommand } from "./call.ts";
import { createProvider, createRunnerProvider } from "./process-provider.ts";
import type { IProcessProvider, IProcessRunnerProvider } from "./types.ts";
import { assertName, configureWith, describe, hasMethods } from "./validation.ts";

/** Builds an arranged provider. */
export interface IArrangedProviderBuilder<TProvider> {
  /** Builds the provider. Each one starts at the first run of every sequence. */
  create(): TProvider;
}

/** Starts building the provider of one arranged program: pick the mode first. */
export interface IDeterministicProcessProviderBuilder {
  /**
   * The program does what `configure` declares, and no real one is ever started, e.g.
   * `(arrange) => arrange.withFixedRun({ output: "ready" })`.
   * @throws {TypeError} If `configure` is not a function declaring what the program does, or a run
   * has a `delay` but `withTimeSource()` was not called.
   */
  asArranged(
    configure: (arrange: IArrangedProcessOptions) => IDeclaredArrangedRunsOptions,
  ): IArrangedProviderBuilder<IProcessProvider>;
}

/** Starts building the provider of several arranged programs: pick the mode first. */
export interface IDeterministicProcessRunnerProviderBuilder {
  /**
   * Runs only the programs that `configure` declares, which never start a real one, e.g.
   * `(arrange) => arrange.forProcess("git", (git) => git.withFixedRun({ output: "clean" }))`.
   * @throws {TypeError} If `configure` is not a function returning the options it was given, or a
   * run has a `delay` but `withTimeSource()` was not called.
   */
  asArranged(
    configure: (arrange: IArrangedProcessRunnerOptions) => IArrangedProcessRunnerOptions<never>,
  ): IArrangedProviderBuilder<IProcessRunnerProvider>;
}

/** Starts building the provider of our own program: pick the mode first. */
export interface IDeterministicCurrentProcessProviderBuilder {
  /**
   * Our own program receives what `configure` declares, e.g.
   * `(arrange) => arrange.withFixedRun({ args: ["--verbose"], input: "yes" })`.
   * @throws {TypeError} If `configure` is not a function declaring what the program receives, or
   * its run has a `delay` but `withTimeSource()` was not called.
   */
  asArranged(
    configure: (arrange: IArrangedCurrentProcessOptions) => IDeclaredCurrentRunOptions,
  ): IArrangedProviderBuilder<IArrangedCurrentProcessProvider>;
}

/** What the runs may need: files for a `path`, and a clock for a `delay`. */
class SourceOptions {
  filesystem: IProcessFilesystem | undefined;
  time: IProcessTimeSource | undefined;

  withFilesystemSource(filesystem: IProcessFilesystem): this {
    if (!hasMethods(filesystem?.file, "streamRead", "streamWrite")) {
      throw new TypeError(
        "withFilesystemSource() takes a filesystem provider, with file.streamRead and file.streamWrite",
      );
    }
    this.filesystem = filesystem;
    return this;
  }

  withTimeSource(time: IProcessTimeSource): this {
    if (!hasMethods(time?.scheduler?.timers, "wait")) {
      throw new TypeError("withTimeSource() takes a time provider, with scheduler.timers.wait");
    }
    this.time = time;
    return this;
  }

  /** @throws {TypeError} If the run of `who` has a delay, but there is no time source. */
  assertTimeFor(who: string, isDelayed: boolean): void {
    if (isDelayed && this.time === undefined) {
      throw new TypeError(`The run of ${who} has a delay, which needs withTimeSource(time)`);
    }
  }
}

class ProcessOptions extends SourceOptions {
  readonly runs = new RunsOptions(false);

  withFixedRun(run: unknown): this {
    this.runs.withFixedRun(run);
    return this;
  }

  withRunSequence(runs: readonly unknown[], options?: ISequenceOptions): this {
    this.runs.withRunSequence(runs, options);
    return this;
  }

  withFailure(reason: unknown): this {
    this.runs.withFailure(reason);
    return this;
  }
}

class ProcessRunnerOptions extends SourceOptions {
  readonly plans: Map<string, ProgramPlan> = new Map();

  forProcess(program: unknown, configure: unknown): this {
    assertName("forProcess()'s program", program);
    if (this.plans.has(program)) {
      throw new TypeError(`forProcess() was already called for ${describe(program)}`);
    }
    this.plans.set(program, readPlan(configure));
    return this;
  }
}

class CurrentProcessOptions extends SourceOptions {
  run: ICurrentRun | undefined;

  withFixedRun(run: unknown): this {
    if (this.run !== undefined) throw new TypeError("The current program has only one run");
    this.run = readCurrentRun(run);
    return this;
  }
}

/** The provider of arranged programs, on what `options` had when this is called. */
function createHost(
  { filesystem, time }: SourceOptions,
  declared: ReadonlyMap<string, ProgramPlan>,
): () => ArrangedHost {
  const plans = new Map(declared);
  return () => new ArrangedHost(plans, { filesystem, time });
}

/**
 * Starts building the provider of one program, which does what a test declares:
 * `createProcessProvider("fakeServer").asArranged(...).create()`. `program` and `args` only fill
 * the properties of the same names.
 * @throws {TypeError} If any of it is invalid.
 */
export function createDeterministicProcessProvider(
  program: string,
  args?: readonly string[],
): IDeterministicProcessProviderBuilder {
  const command = readCommand(program, args);
  return {
    asArranged(configure) {
      const options = new ProcessOptions();
      const example = '(arrange) => arrange.withFixedRun({ output: "ready" })';
      const isDeclared = (): boolean => options.runs.plan !== undefined;
      configureWith("asArranged", configure, options, example, isDeclared);
      const plan = options.runs.plan as ProgramPlan;
      options.assertTimeFor(describe(program), hasDelay(plan));
      const host = createHost(options, new Map([[program, plan]]));
      return { create: () => createProvider(host(), command) };
    },
  };
}

/** Starts building the provider of several programs, which do what a test declares. */
export function createDeterministicProcessRunnerProvider(): IDeterministicProcessRunnerProviderBuilder {
  return {
    asArranged(configure) {
      const options = new ProcessRunnerOptions();
      const example =
        '(arrange) => arrange.forProcess("git", (git) => git.withFixedRun({ output: "clean" }))';
      configureWith("asArranged", configure, options, example);
      for (const [program, plan] of options.plans) {
        options.assertTimeFor(describe(program), hasDelay(plan));
      }
      const host = createHost(options, options.plans);
      return { create: () => createRunnerProvider(host()) };
    },
  };
}

/** Starts building the provider of our own program, which receives what a test declares. */
export function createDeterministicCurrentProcessProvider(): IDeterministicCurrentProcessProviderBuilder {
  return {
    asArranged(configure) {
      const options = new CurrentProcessOptions();
      const example = '(arrange) => arrange.withFixedRun({ input: "yes" })';
      configureWith("asArranged", configure, options, example, () => options.run !== undefined);
      const { time } = options;
      const run = options.run as ICurrentRun;
      options.assertTimeFor("the current program", hasDelayEvent(run));
      return {
        create: () => createArrangedCurrentProcess(new ArrangedCurrentHost(run, time)),
      };
    },
  };
}
