import { expectTypeOf, test } from "vite-plus/test";
import {
  createCurrentProcessProvider as createArrangedCurrent,
  createProcessProvider as createArrangedProcess,
  createProcessRunnerProvider as createDeterministic,
  type IArrangedCurrentProcessOptions,
  type IArrangedCurrentProcessProvider,
  type IArrangedProcessOptions,
  type IArrangedProcessRunnerOptions,
  type IArrangedRunsOptions,
  type IProcessFilesystem,
  type IProcessTimeSource,
  type TimedProcessEvent,
} from "../src/deterministic.ts";
import {
  createCurrentProcessProvider,
  createProcessProvider,
  createProcessRunnerProvider as createNative,
  type ICurrentProcessProvider,
  type IDisposableStream,
  type IProcessExit,
  type IProcessProvider,
  type IProcessRunner,
  type IProcessRunnerProvider,
  type IProcessRunOptions,
  type IProcessStreamRunner,
  type ISignalSubscription,
  type IWritableStream,
} from "../src/index.ts";

// These tests run in the type checker (`vp check`): each @ts-expect-error must stay an error.
// The calls sit in functions never called, so they never run.

declare const process: IProcessRunnerProvider;
declare const server: IProcessProvider;
declare const current: ICurrentProcessProvider;
declare const loose: IProcessRunOptions;
declare const pieces: IDisposableStream<Uint8Array>;
declare const writable: IWritableStream;
declare const filesystem: IProcessFilesystem;
declare const time: IProcessTimeSource;

test("both modes give a provider", () => {
  expectTypeOf(() =>
    createNative().asNative().create(),
  ).returns.toEqualTypeOf<IProcessRunnerProvider>();
  expectTypeOf(() =>
    createDeterministic()
      .asArranged((arrange) => arrange)
      .create(),
  ).returns.toEqualTypeOf<IProcessRunnerProvider>();
  expectTypeOf<IProcessRunnerProvider>().toExtend<IProcessRunner & IProcessStreamRunner>();

  expectTypeOf(() =>
    createProcessProvider("node", ["server.js"], { currentDirectory: "/" }).asNative().create(),
  ).returns.toEqualTypeOf<IProcessProvider>();
  expectTypeOf(() =>
    createArrangedProcess("fakeServer")
      .asArranged((arrange) => arrange.withFixedRun({}))
      .create(),
  ).returns.toEqualTypeOf<IProcessProvider>();

  expectTypeOf(() =>
    createCurrentProcessProvider().asNative().create(),
  ).returns.toEqualTypeOf<ICurrentProcessProvider>();
  expectTypeOf(() =>
    createArrangedCurrent()
      .asArranged((arrange) => arrange.withFixedRun({}))
      .create(),
  ).returns.toEqualTypeOf<IArrangedCurrentProcessProvider>();
  expectTypeOf<IArrangedCurrentProcessProvider>().toExtend<ICurrentProcessProvider>();
});

test("one program is not a runner, and its calls can't change it", () => {
  // @ts-expect-error a runner needs a program
  expectTypeOf(() => createProcessProvider()).toBeFunction();
  // @ts-expect-error a runner has no program of its own
  expectTypeOf(() => createNative("git")).toBeFunction();
  // @ts-expect-error in tests, no program is really configured
  expectTypeOf(() => createArrangedProcess("a", [], { currentDirectory: "/" })).toBeFunction();
  expectTypeOf<IProcessProvider>().not.toExtend<IProcessRunnerProvider>();
  expectTypeOf<IProcessRunnerProvider>().not.toExtend<IProcessProvider>();
  expectTypeOf<IProcessProvider["program"]>().toEqualTypeOf<string>();
  expectTypeOf<IProcessProvider["args"]>().toEqualTypeOf<readonly string[]>();
  expectTypeOf(async () => {
    const { output } = await server.run({ errorOutput: { path: "log" }, as: "bytes" });
    expectTypeOf(output).toEqualTypeOf<Uint8Array>();
    await using lines = await server.streamRun({ as: "lines" });
    expectTypeOf(lines.output).toEqualTypeOf<IDisposableStream<string>>();
    // @ts-expect-error the arguments are already known
    await server.run(["--port", "80"]);
    // @ts-expect-error the arguments are already known
    await server.streamRun(["--port", "80"]);
    // @ts-expect-error the current directory is already known
    await server.run({ currentDirectory: "/" });
    // @ts-expect-error the environment variables are already known
    await server.streamRun({ environmentVariables: { A: "1" } });
    // @ts-expect-error a result has nothing to dispose of
    const result: AsyncDisposable = await server.run();
    // @ts-expect-error it isn't started yet
    const starting: AsyncDisposable = server.streamRun();
    return [result, starting];
  }).toBeFunction();
});

test("what one arranged program does needs no name nor arguments", () => {
  const asArranged = (configure: (arrange: IArrangedProcessOptions) => object): unknown =>
    configure;
  const process = createArrangedProcess("a");

  expectTypeOf(() => {
    process.asArranged((arrange) => arrange.withFixedRun({ input: "a", output: "b" }));
    process.asArranged((arrange) => arrange.withRunSequence([{ exitCode: 1 }, {}]));
    process.asArranged((arrange) => arrange.withFailure("programNotFound"));
    process.asArranged((arrange) =>
      arrange
        .withTimeSource(time)
        .withFilesystemSource(filesystem)
        .withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }, { output: "a" }] }),
    );
    // @ts-expect-error nothing declared
    process.asArranged((arrange) => arrange);
    // @ts-expect-error nothing declared, only a source
    process.asArranged((arrange) => arrange.withTimeSource(time));
    // @ts-expect-error the arguments are already known
    asArranged((arrange) => arrange.withFixedRun({ args: ["a"] }));
    // @ts-expect-error no time source
    asArranged((arrange) => arrange.withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }] }));
    // @ts-expect-error fixed runs, then a sequence
    asArranged((arrange) => arrange.withFixedRun({}).withRunSequence([]));
  }).toBeFunction();
});

test("run gives what the options don't send elsewhere", () => {
  expectTypeOf(async () => {
    const both = await process.run("git", ["status"]);
    expectTypeOf(both.output).toEqualTypeOf<string>();
    expectTypeOf(both.errorOutput).toEqualTypeOf<string>();
    expectTypeOf(both.exitCode).toEqualTypeOf<number>();

    const none = await process.run("sort", [], {
      output: { path: "out.txt", whenExists: "replace" },
      errorOutput: { stream: writable },
    });
    expectTypeOf(none.exitCode).toEqualTypeOf<number>();
    // @ts-expect-error sent to the file
    expectTypeOf(none.output);
    // @ts-expect-error sent to the stream
    expectTypeOf(none.errorOutput);

    const one = await process.run("x", [], { as: "bytes", errorOutput: { path: "e" } });
    expectTypeOf(one.output).toEqualTypeOf<Uint8Array>();

    const unknown = await process.run("x", [], loose);
    expectTypeOf(unknown.output).toEqualTypeOf<string | Uint8Array | undefined>();
  }).toBeFunction();
});

test("streamRun gives the streams that the options don't replace", () => {
  expectTypeOf(async () => {
    const lines = await process.streamRun("x", [], { as: "lines", input: { path: "in.txt" } });
    expectTypeOf(lines.output).toEqualTypeOf<IDisposableStream<string>>();
    expectTypeOf(lines.waitForExit).returns.resolves.toEqualTypeOf<IProcessExit>();
    // @ts-expect-error the input is only an option
    expectTypeOf(lines.input);

    const bytes = await process.streamRun("x", [], { as: "bytes", output: { path: "o" } });
    expectTypeOf(bytes.errorOutput).toEqualTypeOf<IDisposableStream<Uint8Array>>();
    // @ts-expect-error sent to the file
    expectTypeOf(bytes.output);
    // @ts-expect-error not a signal that is supported
    bytes.sendSignal("SIGSTOP");
  }).toBeFunction();
});

test("each option takes exactly one form", () => {
  expectTypeOf(async () => {
    await process.run("x", [], { input: { content: "abc" } });
    await process.run("x", [], { input: { stream: pieces } });
    // @ts-expect-error a bare string could be a path or a content
    await process.run("x", [], { input: "/some/file.txt" });
    // @ts-expect-error a bare string
    await process.run("x", [], { output: "/some/file.txt" });
    // @ts-expect-error two forms
    await process.run("x", [], { input: { content: "abc", stream: pieces } });
    // @ts-expect-error two forms
    await process.run("x", [], { input: { content: "abc", path: "in.txt" } });
    // @ts-expect-error two forms
    await process.run("x", [], { input: { path: "in.txt", stream: pieces } });
    // @ts-expect-error two forms
    await process.run("x", [], { output: { path: "a", stream: writable } });
    // @ts-expect-error two forms
    await process.run("x", [], { errorOutput: { path: "a", stream: writable } });
    // @ts-expect-error whenExists belongs to a path
    await process.run("x", [], { output: { stream: writable, whenExists: "replace" } });
    const both = { input: { content: "abc", stream: pieces } };
    // @ts-expect-error two forms, through a variable
    await process.run("x", [], both);
    // @ts-expect-error two forms
    await process.streamRun("x", [], { input: { content: "abc", stream: pieces } });
    // @ts-expect-error no form
    await process.run("x", [], { input: {} });
    // @ts-expect-error a typo
    await process.run("x", [], { input: { content: "abc" }, outptu: { path: "a" } });
    // @ts-expect-error lines are for streamRun
    await process.run("x", [], { as: "lines" });
  }).toBeFunction();
});

test("an arranged program does exactly one kind of thing", () => {
  const arrange = (_configure: (git: IArrangedRunsOptions) => object): void => {};
  const { asArranged } = {
    asArranged: (configure: (arrange: IArrangedProcessRunnerOptions) => object) => configure,
  };
  const git = (
    configure: Parameters<IArrangedProcessRunnerOptions["forProcess"]>[1],
  ): ReturnType<typeof asArranged> => asArranged((options) => options.forProcess("git", configure));

  expectTypeOf(() => {
    git((runs) => runs.withFixedRun({ args: ["a"] }).withFixedRun({ output: "b" }));
    git((runs) => runs.withRunSequence([{ exitCode: 1 }, {}], { whenExhausted: "cycle" }));
    git((runs) => runs.withFailure("programNotFound"));
    // @ts-expect-error nothing declared
    git((runs) => runs);
    // @ts-expect-error fixed runs, then a sequence
    arrange((runs) => runs.withFixedRun({}).withRunSequence([]));
    // @ts-expect-error a sequence, then fixed runs
    arrange((runs) => runs.withRunSequence([]).withFixedRun({}));
    // @ts-expect-error a failure, then fixed runs
    arrange((runs) => runs.withFailure("other").withFixedRun({}));
  }).toBeFunction();
});

test("a run is whole or sequenced, and an event is one thing", () => {
  const arrange = (_configure: (git: IArrangedRunsOptions) => object): void => {};

  expectTypeOf(() => {
    arrange((git) => git.withFixedRun({ input: "a", output: "b", errorOutput: "c" }));
    arrange((git) => git.withFixedRun({ eventSequence: [{ input: "a" }, { signal: "SIGHUP" }] }));
    // @ts-expect-error whole and sequenced
    arrange((git) => git.withFixedRun({ output: "a", eventSequence: [{ output: "b" }] }));
    // @ts-expect-error whole and sequenced
    arrange((git) => git.withRunSequence([{ input: "a", eventSequence: [{ output: "b" }] }]));
    // @ts-expect-error two things in one event
    arrange((git) => git.withFixedRun({ eventSequence: [{ signal: "SIGUSR1", output: "a" }] }));
    // @ts-expect-error two things in one event
    arrange((git) => git.withFixedRun({ eventSequence: [{ input: "a", output: "a" }] }));
    // @ts-expect-error a program never sees SIGKILL
    arrange((git) => git.withFixedRun({ eventSequence: [{ signal: "SIGKILL" }] }));
  }).toBeFunction();
});

test("a delay needs a time source", () => {
  const asArranged = (
    configure: Parameters<ReturnType<typeof createDeterministic>["asArranged"]>[0],
  ): unknown => createDeterministic().asArranged(configure);

  expectTypeOf(() => {
    asArranged((arrange) =>
      arrange
        .forProcess("npm", (npm) => npm.withFixedRun({ eventSequence: [{ output: "a" }] }))
        .withTimeSource(time)
        .withFilesystemSource(filesystem)
        .forProcess("git", (git) =>
          git
            .withFixedRun({ args: ["a"] })
            .withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }, { output: "a" }] }),
        ),
    );
    asArranged((arrange) =>
      arrange.forProcess("git", (git) =>
        // @ts-expect-error no time source
        git.withFixedRun({ eventSequence: [{ delay: { seconds: 1 } }] }),
      ),
    );
    asArranged((arrange) =>
      arrange
        .forProcess("git", (git) =>
          // @ts-expect-error the time source comes too late
          git.withRunSequence([{ eventSequence: [{ delay: { seconds: 1 } }] }]),
        )
        .withTimeSource(time),
    );
    // @ts-expect-error a delay and an output
    expectTypeOf<TimedProcessEvent>({ delay: { seconds: 1 }, output: "a" });
  }).toBeFunction();
});

declare const arranged: IArrangedCurrentProcessProvider;

test("the current process gives the format it is asked", () => {
  const { input } = {} as ICurrentProcessProvider;
  expectTypeOf(() => input.read()).returns.toEqualTypeOf<Promise<string>>();
  expectTypeOf(() => input.read({ as: "bytes" })).returns.toEqualTypeOf<Promise<Uint8Array>>();
  expectTypeOf(() => input.streamRead()).returns.toEqualTypeOf<IDisposableStream<string>>();
  expectTypeOf(() => input.streamRead({ as: "bytes" })).returns.toEqualTypeOf<
    IDisposableStream<Uint8Array>
  >();
  expectTypeOf(() => arranged.output.read()).returns.toEqualTypeOf<Promise<string>>();
  expectTypeOf(() => current.output.streamWrite()).returns.toEqualTypeOf<IWritableStream>();
  // @ts-expect-error a whole content has no lines
  expectTypeOf(() => input.read({ as: "lines" })).toBeFunction();
  // @ts-expect-error only a test can read what was printed
  expectTypeOf(() => current.output.read()).toBeFunction();
});

test("only some signals can be handled", () => {
  const { exit, onSignal, sendSignal, waitForSignal } = {} as ICurrentProcessProvider;
  expectTypeOf(() => sendSignal("SIGKILL")).toBeFunction();
  expectTypeOf(() =>
    onSignal(["SIGINT", "SIGTERM"], (signal) => {
      expectTypeOf(signal).toEqualTypeOf<"SIGINT" | "SIGTERM">();
    }),
  ).returns.toEqualTypeOf<ISignalSubscription>();
  expectTypeOf(() => waitForSignal("SIGHUP")).returns.toEqualTypeOf<Promise<"SIGHUP">>();
  expectTypeOf(() => exit(1)).returns.toBeNever();
  // @ts-expect-error no program can handle it
  expectTypeOf(() => onSignal("SIGKILL", () => {})).toBeFunction();
  // @ts-expect-error no program can handle it
  expectTypeOf(() => waitForSignal(["SIGKILL"])).toBeFunction();
});

test("what the current process receives is declared, not what it does", () => {
  const own = createArrangedCurrent();
  const loosely = (configure: (arrange: IArrangedCurrentProcessOptions) => object): unknown =>
    configure;
  const delayed = { eventSequence: [{ delay: { seconds: 1 } }] };

  expectTypeOf(() => {
    own.asArranged((arrange) => arrange.withFixedRun({ args: ["a"], input: "b" }));
    own.asArranged((arrange) =>
      arrange.withFixedRun({ eventSequence: [{ input: "b" }, { signal: "SIGINT" }] }),
    );
    own.asArranged((arrange) => arrange.withTimeSource(time).withFixedRun(delayed));
    // @ts-expect-error nothing is declared
    own.asArranged((arrange) => arrange);
    // @ts-expect-error the code under test gives it
    loosely((arrange) => arrange.withFixedRun({ exitCode: 1 }));
    // @ts-expect-error an event instead
    loosely((arrange) => arrange.withFixedRun({ input: "", eventSequence: [] }));
    // @ts-expect-error it is running: it can't fail to start
    loosely((arrange) => arrange.withFailure("other"));
    // @ts-expect-error it needs a time source
    loosely((arrange) => arrange.withFixedRun(delayed));
  }).toBeFunction();
});
