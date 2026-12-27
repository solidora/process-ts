import {
  createSequenceReader,
  declareSequence,
  type ISequenceDeclaration,
  type ISequenceOptions,
} from "@solidora/core";
import type { IProcessDuration } from "./arranged-types.ts";
import { encode } from "./content.ts";
import { errorReasons, type ProcessErrorReason } from "./errors.ts";
import type { HandleableSignal } from "./current-types.ts";
import {
  assertExitCode,
  assertObject,
  assertOneOf,
  configureWith,
  describe,
  HANDLEABLE_SIGNALS,
  readArgs,
  readOnlyKey,
} from "./validation.ts";

/** One thing that happens in a run, checked. */
export type RunEvent =
  | { readonly kind: "input"; readonly bytes: Uint8Array }
  | { readonly kind: "output" | "errorOutput"; readonly bytes: Uint8Array }
  | { readonly kind: "signal"; readonly signal: HandleableSignal }
  | { readonly kind: "delay"; readonly delay: IProcessDuration };

/** How a run goes: what it receives first, then what happens. */
interface IRunScenario {
  /** Whether the whole input is received before the first event. */
  readonly receivesAll: boolean;
  /** What it must then be, if not anything. */
  readonly input: Uint8Array | undefined;
  readonly events: readonly RunEvent[];
}

/** A run, checked and copied. */
export interface IRun extends IRunScenario {
  readonly args: readonly string[] | undefined;
  readonly exitCode: number;
}

/** What a program was declared to do. */
export type ProgramPlan =
  | { readonly kind: "fixed"; readonly runs: readonly IRun[] }
  | { readonly kind: "sequence"; readonly runs: ISequenceDeclaration<IRun> }
  | { readonly kind: "failure"; readonly reason: ProcessErrorReason };

/** The runs that a call with some arguments may be, the preferred one first. */
export type RunPicker = (args: readonly string[]) => readonly IRun[];

const EVENT_KEYS = ["input", "output", "errorOutput", "signal", "delay"] as const;
const WHOLE_KEYS = ["input", "output", "errorOutput"] as const;

/** Copied: changing the array given afterwards changes nothing. */
const copy = (what: string, content: unknown): Uint8Array => encode(what, content).slice();

function readEvent(event: unknown): RunEvent {
  const kind = readOnlyKey("An event of the eventSequence", event, EVENT_KEYS);
  const { [kind]: value } = event as Record<typeof kind, unknown>;
  if (kind === "signal") {
    assertOneOf("An event's signal", value, HANDLEABLE_SIGNALS);
    return { kind, signal: value };
  }
  if (kind === "delay") {
    assertObject("An event's delay", value);
    return { kind, delay: { ...value } };
  }
  return { kind, bytes: copy(`An event's ${kind}`, value) };
}

function readEvents(run: Readonly<Record<string, unknown>>): IRunScenario {
  const { eventSequence } = run;
  if (!Array.isArray(eventSequence)) throw new TypeError("An eventSequence must be an array");
  const mixed = WHOLE_KEYS.find((key) => run[key] !== undefined);
  if (mixed !== undefined) {
    throw new TypeError(`A run with an eventSequence can't have ${mixed}: make it an event`);
  }
  return {
    receivesAll: false,
    input: undefined,
    events: (eventSequence as unknown[]).map(readEvent),
  };
}

function readWhole(run: Readonly<Record<string, unknown>>): IRunScenario {
  const [input, output, errorOutput] = WHOLE_KEYS.map((key) =>
    run[key] === undefined ? undefined : copy(`A run's ${key}`, run[key]),
  );
  const events: RunEvent[] = [];
  if (output !== undefined) events.push({ kind: "output", bytes: output });
  if (errorOutput !== undefined) events.push({ kind: "errorOutput", bytes: errorOutput });
  return { receivesAll: true, input, events };
}

const readScenario = (run: Readonly<Record<string, unknown>>): IRunScenario =>
  run.eventSequence === undefined ? readWhole(run) : readEvents(run);

function readRun(run: unknown): IRun {
  assertObject("A run", run);
  const { args, exitCode = 0, ...others } = run as Record<string, unknown>;
  assertExitCode("A run's exitCode", exitCode);
  return {
    args: args === undefined ? undefined : readArgs("A run's args", args),
    exitCode,
    ...readScenario(others),
  };
}

/** What `forProcess()` gives to its function. The types only allow one kind of plan. */
class RunsOptions {
  plan: ProgramPlan | undefined;

  withFixedRun(run: unknown): this {
    if (this.plan?.kind === "fixed") {
      this.plan = { kind: "fixed", runs: [...this.plan.runs, readRun(run)] };
      return this;
    }
    this.#assertFree();
    this.plan = { kind: "fixed", runs: [readRun(run)] };
    return this;
  }

  withRunSequence(runs: readonly unknown[], options?: ISequenceOptions): this {
    this.#assertFree();
    const { values, whenExhausted } = declareSequence("run", runs, options);
    this.plan = { kind: "sequence", runs: { values: values.map(readRun), whenExhausted } };
    return this;
  }

  withFailure(reason: unknown): this {
    this.#assertFree();
    assertOneOf("withFailure()'s reason", reason, errorReasons);
    this.plan = { kind: "failure", reason };
    return this;
  }

  #assertFree(): void {
    if (this.plan !== undefined) {
      throw new TypeError("A program has either fixed runs, one sequence of runs, or one failure");
    }
  }
}

/** What our own program receives in its run, checked and copied. */
export interface ICurrentRun {
  readonly args: readonly string[];
  readonly events: readonly RunEvent[];
}

function readCurrentRun(run: unknown): ICurrentRun {
  assertObject("The run of the current program", run);
  const produced = ["output", "errorOutput", "exitCode"].find((key) => key in run);
  if (produced !== undefined) {
    throw new TypeError(
      `The run of the current program can't have ${produced}: the code under test gives it`,
    );
  }
  const { args = [], ...others } = run as Record<string, unknown>;
  const { input, events } = readScenario(others);
  return {
    args: readArgs("A run's args", args),
    events: input === undefined ? events : [{ kind: "input", bytes: input }],
  };
}

/** What `forCurrentProcess()` gives to its function. */
class CurrentRunOptions {
  run: ICurrentRun | undefined;

  withFixedRun(run: unknown): this {
    if (this.run !== undefined) throw new TypeError("The current program has only one run");
    this.run = readCurrentRun(run);
    return this;
  }
}

/** Reads what `configure`, given to `forCurrentProcess()`, declares. */
export function readCurrentPlan(configure: unknown): ICurrentRun {
  const options = new CurrentRunOptions();
  const example = '(current) => current.withFixedRun({ input: "yes" })';
  configureWith("forCurrentProcess", configure, options, example, () => options.run !== undefined);
  return options.run as ICurrentRun;
}

/** Reads what `configure`, given to `forProcess()`, declares. */
export function readPlan(configure: unknown): ProgramPlan {
  const options = new RunsOptions();
  const example = '(git) => git.withFixedRun({ output: "clean" })';
  configureWith("forProcess", configure, options, example, () => options.plan !== undefined);
  return options.plan as ProgramPlan;
}

/** Whether a run has a `delay`. */
export const hasDelayEvent = ({ events }: { readonly events: readonly RunEvent[] }): boolean =>
  events.some(({ kind }) => kind === "delay");

/** Whether a run of `plan` has a `delay`. */
export const hasDelay = (plan: ProgramPlan): boolean => {
  if (plan.kind === "failure") return false;
  const runs = plan.kind === "fixed" ? plan.runs : plan.runs.values;
  return runs.some(hasDelayEvent);
};

const matches = (run: IRun, args: readonly string[]): boolean =>
  run.args === undefined ||
  (run.args.length === args.length && run.args.every((arg, index) => arg === args[index]));

const describeCall = (program: string, args: readonly string[]): string =>
  `run(${describe(program)}, ${JSON.stringify(args)})`;

function pickFixed(program: string, runs: readonly IRun[]): RunPicker {
  const latest = [...runs].reverse();
  const preferred = [
    ...latest.filter(({ args }) => args !== undefined),
    ...latest.filter(({ args }) => args === undefined),
  ];
  return (args) => {
    const candidates = preferred.filter((run) => matches(run, args));
    if (candidates.length === 0) {
      const declared = runs.map((run) => JSON.stringify(run.args)).join(", ");
      throw new Error(
        `${describeCall(program, args)} has no arranged run: withFixedRun() has the args ${declared}`,
      );
    }
    return candidates;
  };
}

function pickNext(program: string, declaration: ISequenceDeclaration<IRun>): RunPicker {
  const reader = createSequenceReader(`run of ${describe(program)}`, declaration);
  return (args) => {
    const run = reader.readNext();
    if (!matches(run, args)) {
      throw new Error(
        `${describeCall(program, args)} was called, but the next arranged run has the args ${JSON.stringify(run.args)}`,
      );
    }
    return [run];
  };
}

/** Picks the runs of `program`, from the first one of its sequence. */
export const createRunPicker = (
  program: string,
  plan: Exclude<ProgramPlan, { readonly kind: "failure" }>,
): RunPicker =>
  plan.kind === "fixed" ? pickFixed(program, plan.runs) : pickNext(program, plan.runs);
