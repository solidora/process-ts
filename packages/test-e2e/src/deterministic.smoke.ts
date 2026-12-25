// The arranged provider, from the package's deterministic entry: it works on every runtime.
import { createProcessProvider } from "@solidora/process/deterministic";
import { check, checkRejects, scenario } from "./scenario.ts";

const { run, streamRun } = createProcessProvider()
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
    const second = streamRun("git", ["pull"], { as: "lines" });
    for await (const line of second.output) lines.push(line);
    check(lines.join("|") === "héllo|world", `lines: got ${lines.join("|")}`);
  },
  "an input is expected": async () => {
    const { output } = await run("sort", [], { input: { content: "b\na\n" } });
    check(output === "a\nb\n", `output: got ${output}`);
  },
  "a program runs until it is disposed of": async () => {
    const server = streamRun("server");
    await server[Symbol.asyncDispose]();
    check((await server.waitForExit()).exitCode === 0, "exit code");
  },
  "a program ends with a signal it doesn't expect": async () => {
    const server = streamRun("server");
    server.sendSignal("SIGINT");
    check((await server.waitForExit()).exitCode === 130, "exit code");
  },
  "declared failures happen": () => checkRejects(() => run("svn"), "programNotFound", "failure"),
});
