import { ArrangedHost } from "./arranged-host.ts";
import type { IArrangedSources } from "./arranged-program.ts";
import { hasDelay, type ProgramPlan, readPlan } from "./arranged-runs.ts";
import type {
  IArrangedProcessOptions,
  IProcessFilesystem,
  IProcessTimeSource,
} from "./arranged-types.ts";
import { createProvider } from "./process-provider.ts";
import type { IProcessProvider } from "./types.ts";
import { assertName, configureWith, describe, hasMethods } from "./validation.ts";

/** Builds an arranged process provider. */
export interface IArrangedProcessProviderBuilder {
  /** Builds the process provider. Each one starts at the first run of every sequence. */
  create(): IProcessProvider;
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
      const { filesystem, time } = options;
      const plans = new Map(options.plans);
      const late = [...plans].find(([, plan]) => hasDelay(plan));
      if (time === undefined && late !== undefined) {
        throw new TypeError(
          `The run of ${describe(late[0])} has a delay, which needs withTimeSource(time)`,
        );
      }
      return { create: () => createProvider(new ArrangedHost(plans, { filesystem, time })) };
    },
  };
}
