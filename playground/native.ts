// Native mode, for production: the system's own programs, through node:child_process.
import { createProcessProvider, createProcessRunnerProvider } from "@solidora/process";
import { withServer } from "./server.ts";
import { readVersion } from "./versions.ts";

// Runs any program, with any arguments.
const runner = createProcessRunnerProvider().asNative().create();

console.log("node   ", await readVersion(runner, "node"));
console.log("missing", await readVersion(runner, "no-such-program"));

// What the program reads, and what it prints. Any exit code is a result, not an error.
const upperCase = `
  process.stdin.on("data", (text) => process.stdout.write(String(text).toUpperCase()));
  process.exitCode = 3;
`;
console.log(
  "run    ",
  await runner.run("node", ["-e", upperCase], { input: { content: "hello" } }),
);

// The output line by line, while the program runs.
const countdown = `
  let left = 3;
  const timer = setInterval(() => {
    console.log(left);
    if (--left === 0) clearInterval(timer);
  }, 300);
`;
const rocket = await runner.streamRun("node", ["-e", countdown], { as: "lines" });
for await (const line of rocket.output) console.log("stream ", line);
console.log("ended  ", await rocket.waitForExit());

// One program, already configured: the code that receives it only runs it.
const serve = `
  console.log("ready");
  setInterval(() => {}, 1000);
`;
const server = createProcessProvider("node", ["-e", serve, "--", "--port", "80"])
  .asNative()
  .create();
await withServer(server, async () => console.log("server  runs with", server.args.slice(-2)));

// Our own program: greet-program.ts reads its arguments and its input, and prints.
const names = { input: { content: "ana\nbob\n" } };
console.log("greet  ", await runner.run("node", ["greet-program.ts", "hi"], names));
console.log("nobody ", await runner.run("node", ["greet-program.ts"]));
