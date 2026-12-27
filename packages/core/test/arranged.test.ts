import { describe, expect, it, vi } from "vite-plus/test";
import {
  createProcessProvider,
  createProcessRunnerProvider,
  type ArrangedRun,
  type IArrangedProcessOptions,
  type IArrangedProcessRunnerOptions,
  type IArrangedRunsOptions,
  type IDeterministicProcessRunnerProviderBuilder,
  type IProcessRunnerProvider,
  type IProcessTimeSource,
  type TimedProcessEvent,
} from "../src/deterministic.ts";
import {
  collect,
  filesystemError,
  ManualTime,
  MemoryFiles,
  RecordingStream,
  settle,
  streamOf,
} from "./helpers.ts";

const asArranged: IDeterministicProcessRunnerProviderBuilder["asArranged"] = (configure) =>
  createProcessRunnerProvider().asArranged(configure);

/** A provider where "tool" has `runs`, fixed, and can use a filesystem and a clock. */
const withRuns = (
  runs: readonly ArrangedRun<TimedProcessEvent>[],
  files = new MemoryFiles(),
  time: IProcessTimeSource = new ManualTime(),
): IProcessRunnerProvider =>
  asArranged((arrange) =>
    arrange
      .withFilesystemSource(files)
      .withTimeSource(time)
      .forProcess("tool", (tool) => {
        const [first, ...others] = runs;
        return others.reduce((options, run) => options.withFixedRun(run), tool.withFixedRun(first));
      }),
  ).create();

const withEvents = (...eventSequence: TimedProcessEvent[]): IProcessRunnerProvider =>
  withRuns([{ eventSequence, exitCode: 5 }]);

describe("the runs of a program", () => {
  it("prefers the args given, then the last declared", async () => {
    const { run } = withRuns([
      { args: ["a"], output: "first a" },
      { args: ["a"], output: "last a" },
      { output: "any" },
      { args: ["b", "c"], output: "b c" },
    ]);

    expect((await run("tool", ["a"])).output).toBe("last a");
    expect((await run("tool", ["b", "c"])).output).toBe("b c");
    expect((await run("tool", ["b"])).output).toBe("any");
    expect((await run("tool")).output).toBe("any");
  });

  it("picks a fixed run by its input", async () => {
    const { run } = withRuns([
      { input: "1", output: "one" },
      { input: new TextEncoder().encode("2"), output: "two" },
    ]);

    expect((await run("tool", [], { input: { content: "1" } })).output).toBe("one");
    expect((await run("tool", [], { input: { stream: streamOf("2") } })).output).toBe("two");
    await expect(run("tool", [], { input: { content: "3" } })).rejects.toThrow(
      '"tool" received the input "3", but its arranged run expects "2" or "1"',
    );
  });

  it("can pick a sequence of events by its input too", async () => {
    const { run } = withRuns([
      { eventSequence: [{ input: "1" }, { output: "events" }] },
      { input: "2", output: "whole" },
    ]);

    expect((await run("tool", [], { input: { content: "1" } })).output).toBe("events");
  });

  it("throws for args without a run", async () => {
    const { run } = withRuns([{ args: ["a"] }, { args: ["b"] }]);

    await expect(run("tool", ["a", "b"])).rejects.toThrow("has no arranged run");
    await expect(run("tool", ["c"])).rejects.toThrow(
      'run("tool", ["c"]) has no arranged run: withFixedRun() has the args ["a"], ["b"]',
    );
  });

  it("throws for a program that isn't arranged", async () => {
    const { run, streamRun } = asArranged((arrange) => arrange).create();
    const stream = new RecordingStream();

    await expect(run("git", [], { output: { stream } })).rejects.toThrow(
      'The program "git" was not arranged: declare it with forProcess("git", ...)',
    );
    expect(stream.disposals).toBe(1);
    await expect(streamRun("git")).rejects.toThrow("was not arranged");
  });

  it("gives a sequence of runs in order, from the first one for each provider", async () => {
    const builder = asArranged((arrange) =>
      arrange.forProcess("git", (git) =>
        git.withRunSequence([
          { args: ["pull"], exitCode: 1, errorOutput: "network error" },
          { output: "done" },
        ]),
      ),
    );
    for (const { run } of [builder.create(), builder.create()]) {
      expect(await run("git", ["pull"])).toEqual({
        exitCode: 1,
        output: "",
        errorOutput: "network error",
      });
      expect((await run("git", ["push"])).output).toBe("done");
      await expect(run("git")).rejects.toThrow(RangeError);
      await expect(run("git")).rejects.toThrow('run of "git"');
    }
    await expect(builder.create().run("git", ["push"])).rejects.toThrow(
      'run("git", ["push"]) was called, but the next arranged run has the args ["pull"]',
    );
  });

  it("can start a sequence again", async () => {
    const { run } = asArranged((arrange) =>
      arrange.forProcess("git", (git) =>
        git.withRunSequence([{ exitCode: 1 }, { exitCode: 2 }], { whenExhausted: "cycle" }),
      ),
    ).create();

    expect([await run("git"), await run("git"), await run("git")]).toMatchObject([
      { exitCode: 1 },
      { exitCode: 2 },
      { exitCode: 1 },
    ]);
  });

  it.each([
    "programNotFound",
    "currentDirectoryNotFound",
    "permissionDenied",
    "fileNotFound",
    "fileAlreadyExists",
    "other",
  ] as const)("can fail to start: %s", async (reason) => {
    const { run } = asArranged((arrange) =>
      arrange.forProcess("svn", (svn) => svn.withFailure(reason)),
    ).create();

    await expect(run("svn")).rejects.toMatchObject({ reason });
  });

  it("tells once each input that a call can have", async () => {
    const { run } = withRuns([{ args: ["a"], input: "1" }]);

    await expect(run("tool", ["a"])).rejects.toThrow(
      /^"tool" received the input "", but its arranged run expects "1"$/,
    );
  });

  it("can't be started when it has a failure", async () => {
    const { run } = asArranged((arrange) =>
      arrange.forProcess("svn", (svn) => svn.withFailure("programNotFound")),
    ).create();

    const error: unknown = await run("svn").catch((thrown: unknown) => thrown);

    expect(error).not.toHaveProperty("cause");
    expect(error).toMatchObject({
      name: "ProcessError",
      message: `"svn" can't be started: programNotFound`,
      reason: "programNotFound",
    });
  });

  it("keeps what was declared, even if its arrays change", async () => {
    const output = new TextEncoder().encode("kept");
    const args = ["a"];
    const { run } = withRuns([{ args, output }]);
    output.fill(0);
    args.push("b");

    const first = await run("tool", ["a"], { as: "bytes" });
    first.output.fill(0);

    expect((await run("tool", ["a"])).output).toBe("kept");
  });
});

describe("the events of a run", () => {
  it("answers each question after it", async () => {
    const answers = new RecordingStream();
    const { run } = withEvents(
      { output: "name? " },
      { input: "bob\n" },
      { output: "hi bob, age? " },
      { errorOutput: "careful" },
      { input: "12\n" },
    );

    const result = await run("tool", [], {
      input: { stream: streamOf("bo", "b\n1", "2\n", "ignored") },
      output: { stream: answers },
    });

    expect(result).toEqual({ exitCode: 5, errorOutput: "careful" });
    expect(answers.pieces).toEqual(["name? ", "hi bob, age? "]);
  });

  it("only takes from the input what each event expects", async () => {
    const { run } = withEvents({ input: "bob" }, { input: "12" }, { input: "end" });

    expect(
      await run("tool", [], { input: { stream: streamOf("b", "ob1", "2e", "nd") } }),
    ).toMatchObject({ exitCode: 5 });
  });

  it("has no empty last line", async () => {
    const { streamRun } = withRuns([{ output: "a\n\nb\n" }]);

    expect(await collect((await streamRun("tool", [], { as: "lines" })).output)).toEqual([
      "a",
      "",
      "b",
    ]);
  });

  it("prints no empty piece", async () => {
    const { streamRun } = withEvents({ output: "" }, { output: "a" }, { output: "" });

    expect(await collect((await streamRun("tool", [], { as: "bytes" })).output)).toHaveLength(1);
  });

  it("throws as soon as an input is wrong, or ends too early", async () => {
    const { run } = withEvents({ input: "bob" });
    const stream = (async function* () {
      yield "ba";
      await new Promise(() => {});
    })();

    await expect(run("tool", [], { input: { stream } })).rejects.toThrow(
      '"tool" received the input "ba", but its arranged run expects "bob"',
    );
    await expect(run("tool", [], { input: { content: "bo" } })).rejects.toThrow('input "bo"');
    await expect(run("tool")).rejects.toThrow('input ""');
  });

  it("makes a caller wait that sends more than is read", async () => {
    let sent = 0;
    const stream = (async function* () {
      for (; sent < 10; sent++) yield "a".repeat(50_000);
    })();
    const time = new ManualTime();
    const { streamRun } = withRuns(
      [{ eventSequence: [{ delay: { seconds: 1 } }, { input: "a".repeat(100_000) }] }],
      undefined,
      time,
    );

    const running = await streamRun("tool", [], { input: { stream } });
    await settle();
    expect(sent).toBe(1);
    await time.move(1);

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    expect(sent).toBeLessThan(5);
  });

  it("reads a large piece in several times", async () => {
    const piece = "a".repeat(100_000);
    const { run } = withEvents({ input: piece }, { input: "b" }, { input: piece });

    expect(
      await run("tool", [], { input: { stream: streamOf(`${piece}b${piece}`) } }),
    ).toMatchObject({ exitCode: 5 });
  });

  it("lets time pass", async () => {
    const time = new ManualTime();
    const { streamRun } = withRuns(
      [{ eventSequence: [{ delay: { seconds: 1, milliseconds: 500 } }, { output: "late" }] }],
      undefined,
      time,
    );
    const stream = new RecordingStream();

    const running = await streamRun("tool", [], { output: { stream } });
    await time.move(1);
    expect(stream.text).toBe("");
    await time.move(0.5);

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    expect(stream.text).toBe("late");
  });

  it.each(["SIGTERM", "SIGINT", "SIGHUP", "SIGUSR1", "SIGUSR2"] as const)(
    "can wait for %s",
    async (signal) => {
      const running = await withEvents({ signal }).streamRun("tool");
      running.sendSignal(signal);

      expect(await running.waitForExit()).toEqual({ exitCode: 5 });
    },
  );

  it("keeps a signal until an event waits for it", async () => {
    const { streamRun } = withEvents(
      { signal: "SIGUSR1" },
      { output: "reloaded" },
      { signal: "SIGTERM" },
      { output: "bye" },
    );
    const running = await streamRun("tool");
    running.sendSignal("SIGTERM");
    running.sendSignal("SIGUSR1");

    expect(await running.waitForExit()).toEqual({ exitCode: 5 });
    expect(await collect(running.output)).toEqual(["reloaded", "bye"]);
  });

  it("ends with a signal that no event left waits for", async () => {
    const { streamRun } = withEvents({ signal: "SIGHUP" }, { signal: "SIGTERM" });
    const running = await streamRun("tool");
    running.sendSignal("SIGHUP");
    running.sendSignal("SIGHUP");
    running.sendSignal("SIGINT");

    expect(await running.waitForExit()).toEqual({ exitCode: 129 });
  });

  it("ends with a signal while it receives its whole input", async () => {
    const { streamRun } = withRuns([{ output: "never" }]);
    const stream = (async function* () {
      await new Promise(() => {});
      yield "";
    })();
    const running = await streamRun("tool", [], { input: { stream } });
    running.sendSignal("SIGUSR2");

    expect(await running.waitForExit()).toEqual({ exitCode: 140 });
    expect(await collect(running.output)).toEqual([]);
  });

  it("refuses to wait for a signal that run can't send", async () => {
    const { run } = withEvents({ signal: "SIGTERM" });

    await expect(run("tool")).rejects.toThrow(
      'The arranged run of "tool" waits for SIGTERM, but run() without the option signal can\'t send any: use streamRun()',
    );
    await expect(run("tool", [], { signal: AbortSignal.timeout(1) })).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });

  it("is forced to end where it waits for something else, once disposed of", async () => {
    const running = await withEvents(
      { signal: "SIGTERM" },
      { output: "not now" },
      { signal: "SIGINT" },
    ).streamRun("tool");
    await running.dispose();
    await running.dispose();

    expect(await running.waitForExit()).toEqual({ exitCode: 137 });
  });

  it("is forced to end 5 seconds later where it lets time pass", async () => {
    const time = new ManualTime();
    const { streamRun } = withRuns(
      [{ eventSequence: [{ signal: "SIGTERM" }, { delay: { minutes: 1 } }] }],
      undefined,
      time,
    );
    const running = await streamRun("tool");
    const disposing = running.dispose();
    await time.move(4);
    await time.move(1);
    await disposing;

    expect(await running.waitForExit()).toEqual({ exitCode: 137 });
  });

  it("can clean up in time, without a clock", async () => {
    const { streamRun } = asArranged((arrange) =>
      arrange.forProcess("server", (server) =>
        server.withFixedRun({ eventSequence: [{ signal: "SIGTERM" }, { output: "bye" }] }),
      ),
    ).create();
    const running = await streamRun("server");
    await running.dispose();

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
  });
});

describe("the paths of a call", () => {
  it("reads and writes them in the filesystem given", async () => {
    const files = new MemoryFiles({ "in.txt": "b\na\n", "out.txt": "before ", err: "before" });
    const { run } = withRuns([{ input: "b\na\n", output: "a\nb\n", errorOutput: "w" }], files);

    const result = await run("tool", [], {
      input: { path: "in.txt" },
      output: { path: "out.txt" },
      errorOutput: { path: "err", whenExists: "replace" },
    });

    expect(result).toEqual({ exitCode: 0 });
    expect(Object.fromEntries(files.contents)).toEqual({
      "in.txt": "b\na\n",
      "out.txt": "before a\nb\n",
      err: "w",
    });
    expect(files.opened).toBe(0);
  });

  it("writes both outputs to one path, in order", async () => {
    const files = new MemoryFiles({ empty: "" });
    const { run } = withRuns(
      [{ eventSequence: [{ output: "1" }, { errorOutput: "2" }, { output: "3" }] }],
      files,
    );

    await run("tool", [], {
      input: { path: "empty" },
      output: { path: "log" },
      errorOutput: { path: "log" },
    });

    expect(files.contents.get("log")).toBe("123");
  });

  it("opens a path given for both outputs once", async () => {
    const files = new MemoryFiles();
    const log = { path: "log", whenExists: "throw" } as const;
    await withRuns([{ output: "a", errorOutput: "b" }], files).run("tool", [], {
      output: log,
      errorOutput: log,
    });

    expect(files.contents.get("log")).toBe("ab");
  });

  it.each([
    ["notFound", "fileNotFound"],
    ["notADirectory", "fileNotFound"],
    ["alreadyExists", "fileAlreadyExists"],
    ["permissionDenied", "permissionDenied"],
    ["noSpace", "other"],
  ])("tells the reason %s of a filesystem as %s", async (reason, expected) => {
    const files = new MemoryFiles();
    vi.spyOn(files.file, "streamRead").mockImplementation(() => {
      throw filesystemError(reason);
    });
    const { run } = withRuns([{}], files);

    await expect(run("tool", [], { input: { path: "a" } })).rejects.toMatchObject({
      reason: expected,
    });
    expect(files.file.streamRead).toHaveBeenCalledWith("a", { as: "bytes" });
  });

  it("tells a file that can't be opened, and closes the others", async () => {
    const files = new MemoryFiles({ "in.txt": "a", "out.txt": "kept" });
    const { run } = withRuns([{}], files);

    await expect(run("tool", [], { input: { path: "missing" } })).rejects.toMatchObject({
      reason: "fileNotFound",
      message: `"tool" can't be started: fileNotFound ("missing")`,
      cause: { reason: "notFound" },
    });
    await expect(
      run("tool", [], {
        input: { path: "in.txt" },
        output: { path: "out.txt", whenExists: "throw" },
      }),
    ).rejects.toMatchObject({ reason: "fileAlreadyExists" });
    expect(files.opened).toBe(0);
  });

  it("tells why it can't start, whatever happens to the files already open", async () => {
    const files = new MemoryFiles();
    vi.spyOn(files.file, "streamRead").mockImplementation(() => {
      const dispose = (): Promise<void> => Promise.reject(new Error("unplugged"));
      const pieces = streamOf(new Uint8Array(1));
      return { [Symbol.asyncIterator]: () => pieces, dispose, [Symbol.asyncDispose]: dispose };
    });

    await expect(
      withRuns([{}], files).run("tool", [], {
        input: { path: "a" },
        output: { path: "missing/a" },
      }),
    ).rejects.toMatchObject({ reason: "fileNotFound" });
  });

  it("tells any other error as it is", async () => {
    const files = new MemoryFiles();
    vi.spyOn(files.file, "streamWrite").mockImplementation(() => {
      throw null;
    });

    await expect(
      withRuns([{}], files).run("tool", [], { output: { path: "a" } }),
    ).rejects.toMatchObject({ reason: "other" });
  });

  it("throws the error of a file it can't write any more", async () => {
    const { run } = withRuns([{ output: "too much" }]);

    await expect(run("tool", [], { output: { path: "a" } })).rejects.toThrow(
      filesystemError("noSpaceLeft"),
    );
  });

  it("throws the error of a file it can't read any more", async () => {
    const files = new MemoryFiles();
    vi.spyOn(files.file, "streamRead").mockImplementation(() => {
      const pieces = (async function* () {
        yield new Uint8Array(1);
        throw new Error("unplugged");
      })();
      const dispose = async (): Promise<void> => {};
      return { [Symbol.asyncIterator]: () => pieces, dispose, [Symbol.asyncDispose]: dispose };
    });

    await expect(withRuns([{}], files).run("tool", [], { input: { path: "a" } })).rejects.toThrow(
      "unplugged",
    );
  });

  it("needs a filesystem", async () => {
    const { run } = asArranged((arrange) =>
      arrange.forProcess("sort", (sort) => sort.withFixedRun({})),
    ).create();

    await expect(run("sort", [], { errorOutput: { path: "log" } })).rejects.toThrow(
      'run("sort") uses the path "log", but no filesystem was arranged: add withFilesystemSource(filesystem)',
    );
  });
});

describe("what can't be declared", () => {
  const git = (configure: (git: IArrangedRunsOptions<ArrangedRun<never>>) => unknown) => () =>
    asArranged((arrange) =>
      arrange.forProcess("git", configure as (git: IArrangedRunsOptions) => object),
    );
  const fixed = (run: unknown) => git((runs) => runs.withFixedRun(run as ArrangedRun<never>));
  const event = (value: unknown) => fixed({ eventSequence: [value] });
  const arranged = (configure: unknown) => () =>
    asArranged(
      configure as (arrange: IArrangedProcessRunnerOptions) => IArrangedProcessRunnerOptions,
    );

  it.each<[string, () => unknown]>([
    ["asArranged() takes a function", arranged(undefined)],
    ["asArranged() needs its function to declare something", arranged(() => {})],
    [
      "forProcess()'s program must be a string that isn't empty",
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange.forProcess("", (runs) => runs.withFixedRun({})),
      ),
    ],
    ["forProcess() needs its function to declare something", git((runs) => runs)],
    [
      'forProcess() was already called for "git"',
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange
          .forProcess("git", (runs) => runs.withFixedRun({}))
          .forProcess("git", (runs) => runs.withFixedRun({})),
      ),
    ],
    [
      "withFilesystemSource() takes a filesystem provider",
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange.withFilesystemSource({ file: {} } as MemoryFiles),
      ),
    ],
    [
      "withTimeSource() takes a time provider",
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange.withTimeSource({} as ManualTime),
      ),
    ],
    [
      "A program has either fixed runs, one sequence of runs, or one failure",
      git((runs) => {
        runs.withFixedRun({});
        return runs.withRunSequence([]);
      }),
    ],
    [
      "A program has either fixed runs",
      git((runs) => {
        runs.withRunSequence([]);
        return runs.withFailure("other");
      }),
    ],
    ["e.g. (arrange) => arrange.forProcess(", arranged(() => {})],
    ["e.g. (git) => git.withFixedRun(", git((runs) => runs)],
    ["needs its function to declare something", git(() => undefined)],
    [
      "withTimeSource() takes a time provider",
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange.withTimeSource(undefined as never),
      ),
    ],
    [
      "withFilesystemSource() takes a filesystem",
      arranged((arrange: IArrangedProcessRunnerOptions) =>
        arrange.withFilesystemSource(undefined as never),
      ),
    ],
    [
      "A program has either fixed runs",
      git((runs) => {
        runs.withFailure("other");
        return runs.withFixedRun({});
      }),
    ],
    [
      `withFailure()'s reason must be "programNotFound"`,
      git((runs) => runs.withFailure("notFound" as "other")),
    ],
    ["A run must be an object, not null", fixed(null)],
    ["A run's args must be an array", fixed({ args: "status" })],
    ["A run's exitCode must be a whole number, not NaN", fixed({ exitCode: NaN })],
    ["A run's exitCode must be a whole number, not 1.5", fixed({ exitCode: 1.5 })],
    ["A run's exitCode must be a whole number, not -1", fixed({ exitCode: -1 })],
    ["A run's output must be a string or a Uint8Array", fixed({ output: 1 })],
    ["An eventSequence must be an array", fixed({ eventSequence: {} })],
    ["A run with an eventSequence can't have output", fixed({ eventSequence: [], output: "a" })],
    [
      "An event of the eventSequence must be exactly one of { input }, { output }",
      event({ input: "a", output: "b" }),
    ],
    ["An event's input must be a string", event({ input: 1 })],
    [`An event's signal must be "SIGTERM"`, event({ signal: "SIGKILL" })],
    ["An event's delay must be an object, not 1", event({ delay: 1 })],
    [
      'The run of "git" has a delay, which needs withTimeSource(time)',
      event({ delay: { seconds: 1 } }),
    ],
    [
      'The run of "git" has a delay',
      git((runs) => runs.withRunSequence([{ eventSequence: [{ delay: {} } as never] }])),
    ],
  ])("throws a TypeError: %s", (message, declare) => {
    expect(declare).toThrow(TypeError);
    expect(declare).toThrow(message);
  });
});

describe("one program", () => {
  it("does what its runs say, in order", async () => {
    const builder = createProcessProvider("npm", ["publish"]).asArranged((arrange) =>
      arrange.withRunSequence([{ exitCode: 1 }, { output: "done" }]),
    );
    for (const npm of [builder.create(), builder.create()]) {
      expect((await npm.run()).exitCode).toBe(1);
      expect((await npm.run()).output).toBe("done");
      await expect(npm.run()).rejects.toThrow(RangeError);
    }
  });

  it("can fail to start", async () => {
    const svn = createProcessProvider("svn")
      .asArranged((arrange) => arrange.withFailure("programNotFound"))
      .create();

    await expect(svn.run()).rejects.toMatchObject({ reason: "programNotFound" });
    await expect(svn.streamRun()).rejects.toMatchObject({ reason: "programNotFound" });
  });

  it("uses files and a clock", async () => {
    const files = new MemoryFiles();
    const time = new ManualTime();
    const server = createProcessProvider("fakeServer")
      .asArranged((arrange) =>
        arrange
          .withFilesystemSource(files)
          .withTimeSource(time)
          .withFixedRun({
            eventSequence: [{ output: "ready" }, { delay: { seconds: 1 } }, { output: "!" }],
          }),
      )
      .create();
    const running = await server.streamRun({ output: { path: "log" } });
    await time.move(0);
    expect(files.contents.get("log")).toBe("ready");
    await time.move(1);

    expect(await running.waitForExit()).toEqual({ exitCode: 0 });
    expect(files.contents.get("log")).toBe("ready!");
  });

  it.each<[string, unknown]>([
    ["asArranged() takes a function", undefined],
    ["e.g. (arrange) => arrange.withFixedRun(", (arrange: unknown) => arrange],
    [
      "A run can't have args: createProcessProvider() already has them",
      (arrange: IArrangedProcessOptions) => arrange.withFixedRun({ args: ["a"] } as never),
    ],
    [
      "A run can't have args",
      (arrange: IArrangedProcessOptions) => arrange.withRunSequence([{ args: [] } as never]),
    ],
    [
      'The run of "tool" has a delay, which needs withTimeSource(time)',
      (arrange: IArrangedProcessOptions) =>
        arrange.withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }] } as never),
    ],
    [
      "A program has either fixed runs",
      (arrange: IArrangedProcessOptions) => {
        arrange.withFixedRun({});
        return arrange.withFailure("other");
      },
    ],
  ])("throws a TypeError: %s", (message, configure) => {
    const declare = (): unknown => createProcessProvider("tool").asArranged(configure as never);

    expect(declare).toThrow(TypeError);
    expect(declare).toThrow(message);
  });
});

describe("the start of a program that is followed", () => {
  it("is over before its input is read", async () => {
    const stream = (async function* () {
      await new Promise(() => {});
      yield "";
    })();
    const running = await withRuns([{ input: "a" }, { input: "b" }]).streamRun("tool", [], {
      input: { stream },
    });
    await running.dispose();

    expect(await running.waitForExit()).toEqual({ exitCode: 143 });
  });

  it("throws for a file that can't be opened", async () => {
    await expect(
      withRuns([{}]).streamRun("tool", [], { input: { path: "missing" } }),
    ).rejects.toMatchObject({ reason: "fileNotFound" });
  });
});
