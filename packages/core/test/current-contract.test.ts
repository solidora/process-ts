import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  createProcessProvider as createArranged,
  type CurrentRun,
  ProcessExitInterruption,
} from "../src/deterministic.ts";
import { createProcessProvider as createNative, type HandleableSignal } from "../src/index.ts";
import { type ProgramName, PROGRAMS } from "./current-programs.ts";
import { NODE } from "./helpers.ts";

interface IScenario {
  readonly args?: readonly string[];
  readonly input?: string;
  /** Each one is sent once this was printed. */
  readonly signals?: readonly (readonly [after: string, signal: HandleableSignal])[];
}

interface IOutcome {
  readonly exitCode: number;
  readonly output: string;
  readonly errorOutput: string;
}

async function runNative(
  name: ProgramName,
  { args = [], input, signals = [] }: IScenario,
): Promise<IOutcome> {
  const { streamRun } = createNative().asNative().create();
  const path = fileURLToPath(new URL("current-programs.ts", import.meta.url));
  const running = streamRun(NODE, [path, name, ...args], {
    input: { content: input ?? "" },
    as: "lines",
  });
  const errors = (async () => {
    let text = "";
    for await (const line of running.errorOutput) text += `${line}\n`;
    return text;
  })();
  const left = [...signals];
  const lines: string[] = [];
  for await (const line of running.output) {
    lines.push(line);
    if (left[0]?.[0] === line) running.sendSignal((left.shift() as (typeof left)[number])[1]);
  }
  const { exitCode } = await running.waitForExit();
  return { exitCode, output: lines.join("\n"), errorOutput: await errors };
}

async function runArranged(
  name: ProgramName,
  { args, input, signals }: IScenario,
): Promise<IOutcome> {
  const run: CurrentRun =
    signals === undefined
      ? { args, input }
      : {
          args,
          eventSequence: signals.flatMap(([after, signal]) => [
            { output: `${after}\n` },
            { signal },
          ]),
        };
  const provider = createArranged()
    .asArranged((arrange) => arrange.forCurrentProcess((current) => current.withFixedRun(run)))
    .create();
  // A program that returns ends with 0: only here nothing says so.
  const exitCode = await PROGRAMS[name](provider).then(
    () => 0,
    (error: ProcessExitInterruption) => {
      expect(error).toBeInstanceOf(ProcessExitInterruption);
      return error.exitCode;
    },
  );
  const { output, errorOutput } = provider.current;
  return {
    exitCode,
    output: (await output.read()).replace(/\n$/, ""),
    errorOutput: await errorOutput.read(),
  };
}

const outcome = (output: string, exitCode = 0, errorOutput = ""): IOutcome => ({
  exitCode,
  output,
  errorOutput,
});

describe.each([
  ["native", runNative],
  ["arranged", runArranged],
])("our own program, %s", (_mode, run) => {
  it("reads lines, prints, and gets its arguments", async () => {
    expect(await run("greet", { args: ["bye"], input: "ana\r\nbéa\n\nbob" })).toEqual(
      outcome("bye ana\nbye béa\nbye \nbye bob"),
    );
  });

  it("exits with its code", async () => {
    expect(await run("greet", {})).toEqual(outcome("", 3, "no name given\n"));
  });

  it("goes on reading where it stopped", async () => {
    expect(await run("question", { input: "one\ntwo\nthree\nfour" })).toEqual(
      outcome(JSON.stringify(["one", "two", "three\nfour", ""])),
    );
    expect(await run("question", { input: "one" })).toEqual(
      outcome(JSON.stringify(["one", "nothing", "", ""])),
    );
  });

  it("prints everything before the end of a stream, and can still print", async () => {
    const input = "0123456789é".repeat(30_000);
    expect(await run("copy", { input })).toEqual(outcome(`${input}|end`));
  });

  it("waits for a signal among several", async () => {
    expect(await run("serve", { signals: [["ready", "SIGTERM"]] })).toEqual(
      outcome("ready\nstopped by SIGTERM"),
    );
  });

  it("handles a signal each time, and may exit there", async () => {
    const signals = [
      ["ready", "SIGHUP"],
      ["reload 1", "SIGHUP"],
    ] as const;
    expect(await run("insist", { signals })).toEqual(outcome("ready\nreload 1\nreload 2", 5));
  });

  it("is ended by a signal that nothing handles any more", async () => {
    expect(await run("selfTerminate", {})).toEqual(outcome("", 143));
  });

  it("can send itself a signal it handles", async () => {
    expect(await run("selfSignal", {})).toEqual(outcome("SIGHUP SIGHUP"));
  });

  it("can stop reading while nothing comes", async () => {
    expect(await run("impatient", { input: "" })).toEqual(outcome("read 0"));
  });
});
