// The arranged provider, from the package's deterministic entry: it works on every runtime.
import {
  createCurrentProcessProvider,
  createProcessProvider,
  createProcessRunnerProvider,
  ProcessExitInterruption,
} from "@solidora/process/deterministic";
import { check, checkRejects, scenario } from "./scenario.ts";

const { run, streamRun } = createProcessRunnerProvider()
  .asArranged((arrange) =>
    arrange
      .forProcess("git", (git) =>
        git.withRunSequence([
          { args: ["pull"], exitCode: 1, errorOutput: "network error" },
          { args: ["pull"], output: "héllo\nworld\n" },
        ]),
      )
      .forProcess("sort", (sort) => sort.withFixedRun({ input: "b\na\n", output: "a\nb\n" }))
      .forProcess("server", (server) =>
        server.withFixedRun({
          eventSequence: [{ output: "ready" }, { signal: "SIGTERM" }, { output: "bye" }],
        }),
      )
      .forProcess("svn", (svn) => svn.withFailure("programNotFound")),
  )
  .create();

export const done: Promise<void> = scenario({
  "runs are given in order": async () => {
    const first = await run("git", ["pull"]);
    check(first.exitCode === 1 && first.errorOutput === "network error", "first run");
    const lines: string[] = [];
    const second = await streamRun("git", ["pull"], { as: "lines" });
    for await (const line of second.output) lines.push(line);
    check(lines.join("|") === "héllo|world", `lines: got ${lines.join("|")}`);
  },
  "an input is expected": async () => {
    const { output } = await run("sort", [], { input: { content: "b\na\n" } });
    check(output === "a\nb\n", `output: got ${output}`);
  },
  "a program runs until it is disposed of": async () => {
    const server = await streamRun("server");
    await server[Symbol.asyncDispose]();
    check((await server.waitForExit()).exitCode === 0, "exit code");
  },
  "a program ends with a signal it doesn't expect": async () => {
    const server = await streamRun("server");
    server.sendSignal("SIGINT");
    check((await server.waitForExit()).exitCode === 130, "exit code");
  },
  "one program is already configured": async () => {
    const server = createProcessProvider("fakeServer", ["--port", "80"])
      .asArranged((arrange) => arrange.withFixedRun({ output: "ready" }))
      .create();
    check(`${server.program} ${server.args.join(" ")}` === "fakeServer --port 80", "command");
    check((await server.run()).output === "ready", "output");
  },
  "our own program reads, prints, handles signals and exits": async () => {
    const current = createCurrentProcessProvider()
      .asArranged((arrange) =>
        arrange.withFixedRun({
          args: ["hello"],
          eventSequence: [{ input: "héllo\nbob\n" }, { output: "ready" }, { signal: "SIGTERM" }],
        }),
      )
      .create();
    check(current.args.join() === "hello", "arguments");
    const lines: string[] = [];
    for await (const line of current.input.streamRead({ as: "lines" })) {
      // The input only ends after the last event.
      if (lines.push(line) === 2) break;
    }
    check(lines.join("|") === "héllo|bob", `lines: got ${lines.join("|")}`);
    const stopping = current.waitForSignal(["SIGINT", "SIGTERM"]);
    await current.output.write("ready");
    check((await stopping) === "SIGTERM", "signal");
    try {
      current.exit(4);
    } catch (error) {
      check(error instanceof ProcessExitInterruption && error.exitCode === 4, "interruption");
    }
    check((await current.waitForExit()).exitCode === 4, "exit code");
    check((await current.output.read()) === "ready", "output");
  },
  "declared failures happen": async () => {
    await checkRejects(() => run("svn"), "programNotFound", "failure");
    await checkRejects(() => streamRun("svn"), "programNotFound", "failure of streamRun");
  },
});
