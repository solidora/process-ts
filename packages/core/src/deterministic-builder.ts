import { ArrangedCurrentHost } from "./arranged-current-host.ts";
import { ArrangedHost } from "./arranged-host.ts";
import { createArrangedCurrentProcess } from "./arranged-current-process.ts";
import type { IArrangedSources } from "./arranged-program.ts";
import {
  hasDelay,
  hasDelayEvent,
  type ICurrentRun,
  type ProgramPlan,
  readCurrentPlan,
  readPlan,
} from "./arranged-runs.ts";
import type {
  IArrangedProcessOptions,
  IArrangedProcessProvider,
  IProcessFilesystem,
  IProcessTimeSource,
} from "./arranged-types.ts";
import { createProvider } from "./process-provider.ts";
import { assertName, configureWith, describe, hasMethods } from "./validation.ts";

/** Builds an arranged process provider. */
export interface IArrangedProcessProviderBuilder {
  /** Builds the process provider. Each one starts at the first run of every sequence. */
  create(): IArrangedProcessProvider;
}

/** Starts building a deterministic process provider: pick the mode first. */
export interface IDeterministicProcessProviderBuilder {
  /**
   * Runs only the programs that `configure` declares, which never start a real one, e.g.
   * `(arrange) => arrange.forProcess("git", (git) => git.withFixedRun({ output: "clean" }))`.
   * @throws {TypeError} If `configure` is not a function returning the options it was given, or a
   * run has a `delay` but `withTimeSource()` was not called.
   */
  asArranged(
    configure: (arrange: IArrangedProcessOptions) => IArrangedProcessOptions<never>,
  ): IArrangedProcessProviderBuilder;
}

const EXAMPLE =
  '(arrange) => arrange.forProcess("git", (git) => git.withFixedRun({ output: "clean" }))';

class ArrangedProcessOptions implements IArrangedSources {
  readonly plans: Map<string, ProgramPlan> = new Map();
  currentRun: ICurrentRun | undefined;
  filesystem: IProcessFilesystem | undefined;
  time: IProcessTimeSource | undefined;

  forProcess(program: unknown, configure: unknown): this {
    assertName("forProcess()'s program", program);
    if (this.plans.has(program)) {
      throw new TypeError(`forProcess() was already called for ${describe(program)}`);
    }
    this.plans.set(program, readPlan(configure));
    return this;
  }

  forCurrentProcess(configure: unknown): this {
    if (this.currentRun !== undefined) {
      throw new TypeError("forCurrentProcess() was already called");
    }
    this.currentRun = readCurrentPlan(configure);
    return this;
  }

  /** Whose run has a delay, if any has. */
  findDelayed(): string | undefined {
    if (this.currentRun !== undefined && hasDelayEvent(this.currentRun)) {
      return "the current program";
    }
    const delayed = [...this.plans].find(([, plan]) => hasDelay(plan));
    return delayed && describe(delayed[0]);
  }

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
}

/** Starts building a deterministic process provider: `asArranged()` runs what a test declares. */
export function createDeterministicProcessProvider(): IDeterministicProcessProviderBuilder {
  return {
    asArranged(configure) {
      const options = new ArrangedProcessOptions();
      configureWith("asArranged", configure, options, EXAMPLE);
      const { currentRun, filesystem, time } = options;
      const plans = new Map(options.plans);
      const delayed = options.findDelayed();
      if (time === undefined && delayed !== undefined) {
        throw new TypeError(`The run of ${delayed} has a delay, which needs withTimeSource(time)`);
      }
      return {
        create: () => {
          const current = new ArrangedCurrentHost(currentRun, time);
          const host = new ArrangedHost(plans, { filesystem, time }, () => current.assertNotOver());
          return createProvider(host, createArrangedCurrentProcess(current));
        },
      };
    },
  };
}
