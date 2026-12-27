// Arranged mode, for tests: no program is started, and each run goes as declared here.
import { createProcessProvider } from "@solidora/process/deterministic";
import { readVersion } from "./versions.ts";

const process = createProcessProvider()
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

console.log("node  ", await readVersion(process, "node"));
console.log("git   ", await readVersion(process, "git"));
console.log("retry ", await readVersion(process, "git"));
console.log("svn   ", await readVersion(process, "svn"));

const server = process.streamRun("server", [], { as: "lines" });
for await (const line of server.output) {
  console.log("server", line);
  if (line === "listening") server.sendSignal("SIGTERM");
}
console.log("ended ", await server.waitForExit());
