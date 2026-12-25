import { describe, test } from "vite-plus/test";
import { createProcessProvider, type IProcessProvider } from "../src/deterministic.ts";

// Arranged only: starting a real program, the system's own work would dominate the measurement.

// Every asynchronous benchmark is an `async` function, not one returning a promise: CodSpeed only
// awaits the former.

/** Operations per benchmark iteration: one takes too little time to measure on its own. */
const BATCH = 100;

const TEXT = "The quick brown fox jumps over the lazy dog.\n".repeat(20_000);

const create = (): IProcessProvider =>
  createProcessProvider()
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

const repeat = async (run: () => Promise<unknown>): Promise<void> => {
  for (let index = 0; index < BATCH; index++) await run();
};

describe("arranged provider", () => {
  const { run, streamRun } = create();

  test("small programs", async ({ bench }) => {
    await bench.compare(
      bench("run a program", async () => repeat(() => run("git", ["status"]))),
      bench("run a sequence of events", async () =>
        repeat(() => run("ask", [], { input: { content: "bob" } }))),
      bench("follow a program", async () =>
        repeat(async () => {
          await using running = streamRun("git", ["status"]);
          for await (const _ of running.output);
        })),
    );
  });

  test("large inputs and outputs", async ({ bench }) => {
    await bench.compare(
      bench("send and collect a large text", async () =>
        run("cat", [], { input: { content: TEXT } })),
      bench("stream the lines of a large output", async () => {
        await using running = streamRun("cat", [], { as: "lines", input: { content: TEXT } });
        let count = 0;
        for await (const line of running.output) count += line.length;
        return count;
      }),
    );
  });

  test("create", async ({ bench }) => {
    await bench("create a provider with 100 programs", () => create()).run();
  });
});
