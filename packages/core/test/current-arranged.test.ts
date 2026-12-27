import { describe, expect, it, vi } from "vite-plus/test";
import {
  createProcessProvider,
  type CurrentRun,
  type IArrangedProcessOptions,
  type IArrangedProcessProvider,
  ProcessExitInterruption,
  type TimedProcessEvent,
} from "../src/deterministic.ts";
import { collect, ManualTime, settle } from "./helpers.ts";

type Arrange = IArrangedProcessOptions<TimedProcessEvent>;

const create = (
  run: CurrentRun<TimedProcessEvent>,
  time = new ManualTime(),
  others: (arrange: Arrange) => Arrange = (arrange) => arrange,
): IArrangedProcessProvider =>
  createProcessProvider()
    .asArranged((arrange) =>
      others(
        arrange.withTimeSource(time).forCurrentProcess((current) => current.withFixedRun(run)),
      ),
    )
    .create();

/** Whether `promise` is settled once all that can happen has. */
async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  const settleIt = (): void => {
    settled = true;
  };
  promise.then(settleIt, settleIt);
  await settle();
  return settled;
}

describe("the declaration of the current program", () => {
  it("is needed for everything it does", async () => {
    const { current, run } = createProcessProvider()
      .asArranged((arrange) => arrange.forProcess("git", (git) => git.withFixedRun({})))
      .create();
    const message = /was not arranged: declare what it receives with forCurrentProcess/;
    expect(() => current.args).toThrow(message);
    await expect(current.input.read()).rejects.toThrow(message);
    await expect(collect(current.input.streamRead())).rejects.toThrow(message);
    await expect(current.output.write("a")).rejects.toThrow(message);
    await expect(current.output.read()).rejects.toThrow(message);
    await expect(current.waitForSignal("SIGINT")).rejects.toThrow(message);
    await expect(current.waitForExit()).rejects.toThrow(message);
    expect(() => current.onSignal("SIGINT", () => {})).toThrow(message);
    expect(() => current.sendSignal("SIGINT")).toThrow(message);
    expect(() => current.exit()).toThrow(message);
    // The other programs don't need it.
    expect(await run("git")).toEqual({ exitCode: 0, output: "", errorOutput: "" });
  });

  it.each([
    ["not a function", undefined, /forCurrentProcess\(\) takes a function/],
    ["nothing declared", (current: object) => current, /needs its function to declare something/],
  ])("refuses %s", (_what, configure, message) => {
    expect(() =>
      createProcessProvider().asArranged((arrange) =>
        arrange.forCurrentProcess(configure as never),
      ),
    ).toThrow(message);
  });

  it.each([
    [null, "The run of the current program must be an object, not null"],
    [{ exitCode: 1 }, "can't have exitCode: the code under test gives it"],
    [{ output: "a" }, "can't have output: the code under test gives it"],
    [{ errorOutput: undefined }, "can't have errorOutput"],
    [{ args: "a" }, "A run's args must be an array of strings"],
    [{ input: 1 }, "A run's input must be a string or a Uint8Array"],
    [{ input: "a", eventSequence: [] }, "A run with an eventSequence can't have input"],
    [{ eventSequence: [{ signal: "SIGKILL" }] }, "An event's signal must be"],
  ])("refuses the run %o", (run, message) => {
    expect(() => create(run as never)).toThrow(message);
    expect(() => create(run as never)).toThrow(TypeError);
  });

  it("is made once", () => {
    expect(() =>
      create({}, undefined, (arrange) =>
        arrange.forCurrentProcess((current) => current.withFixedRun({})),
      ),
    ).toThrow("forCurrentProcess() was already called");
    const twice = (current: { withFixedRun(run: object): unknown }): unknown => {
      current.withFixedRun({});
      return current.withFixedRun({});
    };
    expect(() =>
      createProcessProvider().asArranged((arrange) => arrange.forCurrentProcess(twice as never)),
    ).toThrow("The current program has only one run");
  });

  it("needs a time source for a delay", () => {
    const run = { eventSequence: [{ delay: { seconds: 1 } }] } as never;
    expect(() =>
      createProcessProvider().asArranged((arrange) =>
        arrange.forCurrentProcess((current) => current.withFixedRun(run)),
      ),
    ).toThrow("The run of the current program has a delay, which needs withTimeSource(time)");
  });

  it("starts again for each provider", async () => {
    const builder = createProcessProvider().asArranged((arrange) =>
      arrange.forCurrentProcess((current) => current.withFixedRun({ input: "a", args: ["b"] })),
    );
    for (const { current } of [builder.create(), builder.create()]) {
      expect(await current.input.read()).toBe("a");
      expect(current.args).toEqual(["b"]);
      expect(current.args).toBe(current.args);
      expect(Object.isFrozen(current.args)).toBe(true);
    }
    expect(create({}).current.args).toEqual([]);
  });

  it("copies the input", async () => {
    const input = new Uint8Array([97]);
    const { current } = create({ input });
    input[0] = 98;
    expect(await current.input.read({ as: "bytes" })).toEqual(new Uint8Array([97]));
  });
});

describe("the input of the current program", () => {
  it("is over at once without any", async () => {
    expect(await create({}).current.input.read()).toBe("");
    expect(await create({ input: "" }).current.input.read()).toBe("");
  });

  it("is given in the format asked for", async () => {
    expect(await collect(create({ input: "a\nb" }).current.input.streamRead())).toEqual(["a\nb"]);
    const { input } = create({ input: "a\nb" }).current;
    expect(await collect(input.streamRead({ as: "bytes" }))).toEqual([
      new TextEncoder().encode("a\nb"),
    ]);
    const lines = create({ input: "é\r\n\n\ufeffb\r" }).current.input.streamRead({ as: "lines" });
    expect(await collect(lines)).toEqual(["é", "", "\ufeffb"]);
    await expect(input.read({ as: "lines" } as never)).rejects.toThrow(
      'The option as must be "text" or "bytes", not "lines"',
    );
    expect(() => input.streamRead({ as: "json" } as never)).toThrow(
      'The option as must be "text", "bytes" or "lines", not "json"',
    );
    await expect(input.read(null as never)).rejects.toThrow("The options must be an object");
  });

  it("joins the pieces of a line", async () => {
    const eventSequence = [{ input: "on" }, { input: "" }, { input: "e\ntw" }, { input: "o" }];
    const { input } = create({ eventSequence }).current;
    expect(await collect(input.streamRead({ as: "lines" }))).toEqual(["one", "two"]);
  });

  it("is read by one at a time", async () => {
    const { input } = create({ eventSequence: [{ signal: "SIGINT" }] }).current;
    const reading = input.streamRead();
    const first = reading[Symbol.asyncIterator]().next();
    await expect(input.read()).rejects.toThrow("The input is already being read");
    await expect(collect(input.streamRead())).rejects.toThrow(TypeError);
    await reading.dispose();
    expect(await first).toEqual({ done: true, value: undefined });
    expect(await isSettled(input.read())).toBe(false);
  });

  it("keeps the start of a line that a disposed stream was reading", async () => {
    const time = new ManualTime();
    const { current } = create(
      { eventSequence: [{ input: "a\nb" }, { delay: { seconds: 1 } }, { input: "c\n" }] },
      time,
    );
    const lines = current.input.streamRead({ as: "lines" });
    const loop = lines[Symbol.asyncIterator]();
    expect(await loop.next()).toEqual({ done: false, value: "a" });
    const next = loop.next();
    await settle();
    await lines[Symbol.asyncDispose]();
    expect(await next).toEqual({ done: true, value: undefined });
    const rest = current.input.read();
    await time.move(1);
    expect(await rest).toBe("bc\n");
  });
});

describe("the outputs of the current program", () => {
  it("can be read back at any time, in both formats", async () => {
    const { current } = create({});
    expect(await current.output.read()).toBe("");
    await current.output.write("a");
    const bytes = new Uint8Array([98]);
    await current.output.write(bytes);
    bytes[0] = 99;
    await current.errorOutput.write("c");
    expect(await current.output.read()).toBe("ab");
    expect(await current.output.read({ as: "bytes" })).toEqual(new Uint8Array([97, 98]));
    expect(await current.errorOutput.read()).toBe("c");
    await expect(current.output.read({ as: "lines" } as never)).rejects.toThrow(TypeError);
    await expect(current.output.write(1 as never)).rejects.toThrow(
      "What is written must be a string or a Uint8Array",
    );
  });

  it("can receive those of a started program, and go on", async () => {
    const { current, run } = create({}, undefined, (arrange) =>
      arrange.forProcess("git", (git) => git.withFixedRun({ output: "o", errorOutput: "e" })),
    );
    const { exitCode } = await run("git", [], {
      output: { stream: current.output.streamWrite() },
      errorOutput: { stream: current.errorOutput.streamWrite() },
    });
    expect(exitCode).toBe(0);
    await current.output.write("k");
    expect(await current.output.read()).toBe("ok");
    expect(await current.errorOutput.read()).toBe("e");
  });

  it("have streams that end", async () => {
    const { current } = create({});
    const stream = current.output.streamWrite();
    await expect(stream.write(1 as never)).rejects.toThrow(TypeError);
    await stream[Symbol.asyncDispose]();
    await stream.dispose();
    await expect(stream.write("a")).rejects.toThrow("The stream was already disposed of");
    expect(await current.output.read()).toBe("");
  });
});

describe("the end of the current program", () => {
  it("stops the code, and all it could still do", async () => {
    const { current, run, streamRun } = create({ input: "a" }, undefined, (arrange) =>
      arrange.forProcess("git", (git) => git.withFixedRun({})),
    );
    await current.output.write("before");
    let interruption: unknown;
    try {
      current.exit(4);
    } catch (error) {
      interruption = error;
    }
    expect(interruption).toBeInstanceOf(ProcessExitInterruption);
    expect(interruption).toMatchObject({
      name: "ProcessExitInterruption",
      exitCode: 4,
      message:
        "The program exited with the code 4. If a catch received this, move exit() out of its try",
    });
    const thrown = (call: () => unknown): unknown => {
      try {
        return call();
      } catch (error) {
        return error;
      }
    };
    expect(thrown(() => current.exit(0))).toBe(interruption);
    expect(thrown(() => current.sendSignal("SIGKILL"))).toBe(interruption);
    expect(thrown(() => current.onSignal("SIGINT", () => {}))).toBe(interruption);
    expect(thrown(() => streamRun("git"))).toBe(interruption);
    const reject = (promise: Promise<unknown>) => expect(promise).rejects.toBe(interruption);
    await reject(run("git"));
    await reject(current.output.write("after"));
    await reject(current.input.read());
    await reject(current.waitForSignal("SIGINT"));

    // The test still can.
    expect(await current.output.read()).toBe("before");
    expect(await current.waitForExit()).toEqual({ exitCode: 4 });
    expect(Object.isFrozen(await current.waitForExit())).toBe(true);
  });

  it("keeps the first exit code when a catch receives the interruption", async () => {
    const { current } = create({});
    const save = async (): Promise<void> => {
      try {
        current.exit(0);
      } catch {
        await current.errorOutput.write("saving failed");
        current.exit(1);
      }
    };
    await expect(save()).rejects.toMatchObject({ exitCode: 0 });
    expect(await current.waitForExit()).toEqual({ exitCode: 0 });
    expect(await current.errorOutput.read()).toBe("");
  });

  it("interrupts what waits", async () => {
    const { current } = create({ eventSequence: [{ delay: { seconds: 1 } }] });
    const waiting = [current.input.read(), current.waitForSignal("SIGINT")];
    const outcomes = Promise.allSettled(waiting);
    expect(await isSettled(Promise.race(waiting))).toBe(false);
    expect(() => current.exit(2)).toThrow(ProcessExitInterruption);
    for (const settled of await outcomes) {
      expect(settled).toMatchObject({ status: "rejected", reason: { exitCode: 2 } });
    }
  });

  it("is waited for", async () => {
    const { current } = create({});
    const exit = current.waitForExit();
    expect(await isSettled(exit)).toBe(false);
    expect(() => current.exit()).toThrow(ProcessExitInterruption);
    expect(await exit).toEqual({ exitCode: 0 });
  });

  it.each([1.5, -1, "1", null, Number.NaN])("refuses the exit code %o", async (exitCode) => {
    const { current } = create({});
    expect(() => current.exit(exitCode as never)).toThrow(
      `The exit code must be a whole number, not ${typeof exitCode === "string" ? '"1"' : String(exitCode)}`,
    );
    expect(await isSettled(current.waitForExit())).toBe(false);
  });
});

describe("the signals of the current program", () => {
  it("wait until the code handles them, one event after the other", async () => {
    const { current } = create({ eventSequence: [{ signal: "SIGHUP" }, { signal: "SIGINT" }] });
    await settle();
    const handled: string[] = [];
    const handling = current.onSignal(["SIGINT", "SIGTERM"], (signal) => void handled.push(signal));
    await settle();
    expect(handled).toEqual([]);
    expect(await current.waitForSignal("SIGHUP")).toBe("SIGHUP");
    await settle();
    expect(handled).toEqual(["SIGINT"]);
    handling[Symbol.dispose]();
    expect(() => current.sendSignal("SIGINT")).toThrow(ProcessExitInterruption);
    expect(await current.waitForExit()).toEqual({ exitCode: 130 });
  });

  it("call every handler, until one exits", async () => {
    const { current } = create({});
    const calls: string[] = [];
    current.onSignal(["SIGINT", "SIGINT"], (signal) => {
      calls.push(`first ${signal}`);
      current.exit(6);
    });
    current.onSignal("SIGINT", () => void calls.push("second"));
    current.sendSignal("SIGINT");
    // Not in the middle of the code that sends it.
    expect(calls).toEqual([]);
    expect(await current.waitForExit()).toEqual({ exitCode: 6 });
    await settle();
    expect(calls).toEqual(["first SIGINT"]);
  });

  it("can't be handled when it kills", async () => {
    const { current } = create({});
    current.onSignal(["SIGINT", "SIGTERM"], () => {});
    expect(() => current.sendSignal("SIGKILL")).toThrow(ProcessExitInterruption);
    expect(await current.waitForExit()).toEqual({ exitCode: 137 });
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("no server");
      },
    ],
    ["rejects", () => Promise.reject(new Error("no server"))],
  ])("end the program when a handler %s", async (_how, handler) => {
    const { current } = create({ eventSequence: [{ signal: "SIGTERM" }] });
    current.onSignal("SIGTERM", handler);
    await expect(current.waitForExit()).rejects.toThrow("no server");
    await expect(current.output.write("a")).rejects.toThrow("no server");
  });

  it("are checked", async () => {
    const { current } = create({});
    const names = '"SIGTERM", "SIGINT", "SIGHUP", "SIGUSR1" or "SIGUSR2"';
    expect(() => current.onSignal("SIGKILL" as never, () => {})).toThrow(
      `A signal to handle must be ${names}, not "SIGKILL"`,
    );
    await expect(current.waitForSignal(["SIGINT", "INT"] as never)).rejects.toThrow('not "INT"');
    await expect(current.waitForSignal([])).rejects.toThrow("At least one signal is needed");
    expect(() => current.onSignal("SIGINT", undefined as never)).toThrow(
      "onSignal() takes a function, e.g. (signal) => server.stop()",
    );
    expect(() => current.sendSignal("INT" as never)).toThrow('The signal must be "SIGTERM"');
    // Nothing is handled by a refused call.
    expect(() => current.sendSignal("SIGINT")).toThrow(ProcessExitInterruption);
  });
});

describe("the event sequence of the current program", () => {
  it("waits for what is printed, to give an answer", async () => {
    const { current } = create({
      eventSequence: [
        { output: "name? " },
        { input: "bob\n" },
        { errorOutput: "sure? " },
        { input: "yes\n" },
        { output: "hi" },
      ],
    });
    const { input, output, errorOutput } = current;
    const answers = input.streamRead({ as: "lines" })[Symbol.asyncIterator]();
    const first = answers.next();
    expect(await isSettled(first)).toBe(false);
    await output.write("na");
    expect(await isSettled(first)).toBe(false);
    await output.write("me? ");
    expect(await first).toEqual({ done: false, value: "bob" });
    // Printed before its turn: it is kept until then.
    await output.write("hi there");
    await errorOutput.write("sure? ");
    expect(await answers.next()).toEqual({ done: false, value: "yes" });
    expect(await answers.next()).toEqual({ done: true, value: undefined });
  });

  it("refuses anything else", async () => {
    const { current } = create({ eventSequence: [{ output: "a" }, { output: "bc" }] });
    await current.output.write("ab");
    const message = 'The current program printed "bd", but its arranged run expects "bc"';
    await expect(current.output.write("d")).rejects.toThrow(message);
    await expect(current.waitForExit()).rejects.toThrow(message);
    await expect(current.input.read()).rejects.toThrow(message);
    expect(await current.output.read()).toBe("abd");
  });

  it("lets time pass", async () => {
    const time = new ManualTime();
    const { current } = create(
      { eventSequence: [{ delay: { minutes: 1 } }, { input: "late" }] },
      time,
    );
    const reading = current.input.read();
    await time.move(59);
    expect(await isSettled(reading)).toBe(false);
    await time.move(1);
    expect(await reading).toBe("late");
  });

  it("ends with the errors of the time source", async () => {
    const wait = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("no clock"));
    const { current } = createProcessProvider()
      .asArranged((arrange) =>
        arrange
          .withTimeSource({ scheduler: { timers: { wait } } })
          .forCurrentProcess((program) =>
            program.withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }] }),
          ),
      )
      .create();
    await expect(current.waitForExit()).rejects.toThrow("no clock");
    expect(wait).toHaveBeenCalledWith(
      { seconds: 1 },
      { signal: expect.any(AbortSignal) as unknown },
    );
  });
});
