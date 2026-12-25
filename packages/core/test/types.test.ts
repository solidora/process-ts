import { expectTypeOf, test } from "vite-plus/test";
import {
  createProcessProvider as createDeterministic,
  type IArrangedProcessOptions,
  type IArrangedRunsOptions,
  type IProcessFilesystem,
  type IProcessTimeSource,
  type TimedProcessEvent,
} from "../src/deterministic.ts";
import {
  createProcessProvider as createNative,
  type IDisposableStream,
  type IProcessExit,
  type IProcessProvider,
  type IProcessRunner,
  type IProcessRunOptions,
  type IProcessStreamRunner,
  type IWritableStream,
} from "../src/index.ts";

// These tests run in the type checker (`vp check`): each @ts-expect-error must stay an error.
// The calls sit in functions never called, so they never run.

declare const process: IProcessProvider;
declare const loose: IProcessRunOptions;
declare const pieces: IDisposableStream<Uint8Array>;
declare const writable: IWritableStream;
declare const filesystem: IProcessFilesystem;
declare const time: IProcessTimeSource;

test("both modes give the same provider", () => {
  expectTypeOf(() => createNative().asNative().create()).returns.toEqualTypeOf<IProcessProvider>();
  expectTypeOf(() =>
    createDeterministic()
      .asArranged((arrange) => arrange)
      .create(),
  ).returns.toEqualTypeOf<IProcessProvider>();
  expectTypeOf<IProcessProvider>().toExtend<IProcessRunner & IProcessStreamRunner>();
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
    const lines = process.streamRun("x", [], { as: "lines", input: { path: "in.txt" } });
    expectTypeOf(lines.output).toEqualTypeOf<IDisposableStream<string>>();
    expectTypeOf(lines.waitForExit).returns.resolves.toEqualTypeOf<IProcessExit>();
    // @ts-expect-error the input is only an option
    expectTypeOf(lines.input);

    const bytes = process.streamRun("x", [], { as: "bytes", output: { path: "o" } });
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
    process.streamRun("x", [], { input: { content: "abc", stream: pieces } });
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
    asArranged: (configure: (arrange: IArrangedProcessOptions) => object) => configure,
  };
  const git = (
    configure: Parameters<IArrangedProcessOptions["forProcess"]>[1],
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
