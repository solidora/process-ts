// Native mode, for production: the system's own programs, through node:child_process.
import { createProcessProvider } from "@solidora/process";
import { readVersion } from "./versions.ts";

const process = createProcessProvider().asNative().create();

console.log("node   ", await readVersion(process, "node"));
console.log("missing", await readVersion(process, "no-such-program"));

// What the program reads, and what it prints. Any exit code is a result, not an error.
const upperCase = `
  process.stdin.on("data", (text) => process.stdout.write(String(text).toUpperCase()));
  process.exitCode = 3;
`;
console.log(
  "run    ",
  await process.run("node", ["-e", upperCase], { input: { content: "hello" } }),
);

// The output line by line, while the program runs.
const countdown = `
  let left = 3;
  const timer = setInterval(() => {
    console.log(left);
    if (--left === 0) clearInterval(timer);
  }, 300);
`;
const rocket = process.streamRun("node", ["-e", countdown], { as: "lines" });
for await (const line of rocket.output) console.log("stream ", line);
console.log("ended  ", await rocket.waitForExit());
