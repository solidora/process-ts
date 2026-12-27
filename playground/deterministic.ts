// Arranged mode, for tests: no program is started, and each run goes as declared here.
import {
  createCurrentProcessProvider,
  createProcessProvider,
  createProcessRunnerProvider,
  ProcessExitInterruption,
} from "@solidora/process/deterministic";
import { greet } from "./greet.ts";
import { withServer } from "./server.ts";
import { readVersion } from "./versions.ts";

// Runs any program that is declared here.
const runner = createProcessRunnerProvider()
  .asArranged((arrange) =>
    arrange
      .forProcess("node", (node) => node.withFixedRun({ args: ["--version"], output: "v26.0.0\n" }))
      // The first call fails, and the next one works.
      .forProcess("git", (git) =>
        git.withRunSequence([
          { exitCode: 1, errorOutput: "network error" },
          { output: "git version 2.50.0\n" },
        ]),
      )
      .forProcess("svn", (svn) => svn.withFailure("programNotFound"))
      // One thing at a time: the server prints, then waits for the signal that stops it.
      .forProcess("server", (server) =>
        server.withFixedRun({
          eventSequence: [{ output: "listening\n" }, { signal: "SIGTERM" }, { output: "bye\n" }],
        }),
      ),
  )
  .create();

console.log("node  ", await readVersion(runner, "node"));
console.log("git   ", await readVersion(runner, "git"));
console.log("retry ", await readVersion(runner, "git"));
console.log("svn   ", await readVersion(runner, "svn"));

const server = await runner.streamRun("server", [], { as: "lines" });
for await (const line of server.output) {
  console.log("server", line);
  if (line === "listening") server.sendSignal("SIGTERM");
}
console.log("ended ", await server.waitForExit());

// One program: only what it does is declared, whatever its arguments.
const fakeServer = createProcessProvider("fakeServer")
  .asArranged((arrange) =>
    arrange.withFixedRun({ eventSequence: [{ output: "ready\n" }, { signal: "SIGTERM" }] }),
  )
  .create();
await withServer(fakeServer, async () => console.log("fake   is ready"));

// Our own program: what it receives is declared, and what it prints is read back.
const current = createCurrentProcessProvider()
  .asArranged((arrange) => arrange.withFixedRun({ args: ["hi"], input: "ana\nbob\n" }))
  .create();
await greet(current);
console.log("greet ", JSON.stringify(await current.output.read()));

const nobody = createCurrentProcessProvider()
  .asArranged((arrange) => arrange.withFixedRun({}))
  .create();
try {
  await greet(nobody);
} catch (error) {
  // In tests, exit() stops the code by throwing this.
  if (!(error instanceof ProcessExitInterruption)) throw error;
}
console.log("nobody", await nobody.waitForExit(), await nobody.errorOutput.read());
