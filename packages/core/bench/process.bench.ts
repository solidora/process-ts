import { describe, test } from "vite-plus/test";
import {
  createCurrentProcessProvider,
  createProcessProvider,
  createProcessRunnerProvider,
  type IArrangedCurrentProcessProvider,
  type IProcessProvider,
  type IProcessRunnerProvider,
} from "../src/deterministic.ts";

// Arranged only: starting a real program, the system's own work would dominate the measurement.

// Every asynchronous benchmark is an `async` function, not one returning a promise: CodSpeed only
// awaits the former.

/** Operations per benchmark iteration: one takes too little time to measure on its own. */
const BATCH = 100;

const TEXT = "The quick brown fox jumps over the lazy dog.\n".repeat(20_000);

const createRunner = (): IProcessRunnerProvider =>
  createProcessRunnerProvider()
    .asArranged((arrange) => {
      for (let index = 0; index < BATCH; index++) {
        arrange.forProcess(`program-${index}`, (program) => program.withFixedRun({}));
      }
      return arrange
        .forProcess("git", (git) => git.withFixedRun({ args: ["status"], output: "clean" }))
        .forProcess("cat", (cat) => cat.withFixedRun({ input: TEXT, output: TEXT }))
        .forProcess("ask", (ask) =>
          ask.withFixedRun({
            eventSequence: [{ output: "name?" }, { input: "bob" }, { output: "hi" }],
          }),
        );
    })
    .create();

const createProgram = (): IProcessProvider =>
  createProcessProvider("git", ["status"])
    .asArranged((arrange) => arrange.withFixedRun({ output: "clean" }))
    .create();

const createCurrent = (input: string): IArrangedCurrentProcessProvider =>
  createCurrentProcessProvider()
    .asArranged((arrange) => arrange.withFixedRun({ args: ["--fast"], input }))
    .create();

const repeat = async (run: () => Promise<unknown>): Promise<void> => {
  for (let index = 0; index < BATCH; index++) await run();
};

describe("arranged provider", () => {
  const { run, streamRun } = createRunner();

  test("small programs", async ({ bench }) => {
    await bench.compare(
      bench("run a program", async () => repeat(() => run("git", ["status"]))),
      bench("run a sequence of events", async () =>
        repeat(() => run("ask", [], { input: { content: "bob" } }))),
      bench("follow a program", async () =>
        repeat(async () => {
          await using running = await streamRun("git", ["status"]);
          for await (const _ of running.output);
        })),
    );
  });

  test("large inputs and outputs", async ({ bench }) => {
    await bench.compare(
      bench("send and collect a large text", async () =>
        run("cat", [], { input: { content: TEXT } })),
      bench("stream the lines of a large output", async () => {
        await using running = await streamRun("cat", [], { as: "lines", input: { content: TEXT } });
        let count = 0;
        for await (const line of running.output) count += line.length;
        return count;
      }),
    );
  });

  test("create", async ({ bench }) => {
    await bench("create a provider with 100 programs", () => createRunner()).run();
  });
});

describe("arranged provider of one program", () => {
  const { run, streamRun } = createProgram();

  test("one configured program", async ({ bench }) => {
    await bench.compare(
      bench("run the program", async () => repeat(() => run())),
      bench("follow the program", async () =>
        repeat(async () => {
          await using running = await streamRun();
          for await (const _ of running.output);
        })),
    );
  });

  test("create one program", async ({ bench }) => {
    await bench("create a provider", () => createProgram()).run();
    await bench("create 100 providers of one program", () => {
      for (let index = 0; index < BATCH; index++) createProgram();
    }).run();
  });
});

// Its input can be read once: each iteration creates its own providers.
describe("arranged provider of the current program", () => {
  test("our own program", async ({ bench }) => {
    await bench.compare(
      bench("read and print", async () =>
        repeat(async () => {
          const { input, output } = createCurrent("bob");
          await output.write(await input.read());
        })),
      bench("handle a signal", async () =>
        repeat(async () => {
          const current = createCurrent("");
          const waiting = current.waitForSignal("SIGHUP");
          current.sendSignal("SIGHUP");
          await waiting;
        })),
      bench("read the lines of a large input", async () => {
        let count = 0;
        for await (const line of createCurrent(TEXT).input.streamRead({ as: "lines" })) {
          count += line.length;
        }
        return count;
      }),
    );
  });

  test("create the current program", async ({ bench }) => {
    await bench("create 100 providers of the current program", () => {
      for (let index = 0; index < BATCH; index++) createCurrent("bob");
    }).run();
  });
});
